import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { Database } from '../common/database/database';
import { forbidden, notFound, unauthorized } from '../common/errors';
import type { Actor, AppRequest } from '../common/request';
import { RULE, Rule } from './decorators';
import { loadAccess } from './load-access';

export interface AccessTokenPayload {
  sub: string;
  cid: string;
  sid: string;
}

/** Global guard: authentication plus authorization. A route without a declared rule is refused. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly jwt: JwtService, private readonly db: Database) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<Rule | undefined>(RULE, [context.getHandler(), context.getClass()]);
    if (!rule) throw forbidden();
    if (rule.kind === 'public') return true;

    const request = context.switchToHttp().getRequest<AppRequest>();
    const actor = await this.authenticate(request);
    request.actor = actor;

    // With pages, taking things away stays with the owner. One's own account is not concerned.
    const removes = request.method === 'DELETE' || /\/(cancel|stop|archive)$/.test(request.path);
    if (actor.access.pages && removes && !/\/auth\//.test(request.path)) throw forbidden();

    if (rule.kind === 'authenticated') return true;
    if (rule.kind === 'platform') {
      if (!actor.isPlatformAdmin) throw forbidden();
      return true;
    }
    if (rule.kind === 'company') {
      if (!actor.access.can(rule.permission)) throw forbidden();
      return true;
    }
    const projectId = request.params[rule.param];
    if (typeof projectId !== 'string' || !isUUID(projectId)) throw notFound();
    // Projects the user cannot see are reported as missing, so their existence is not disclosed.
    if (!actor.access.can('projects.view', projectId)) throw notFound();
    // A company-wide grant matches any id, so also confirm the project belongs to this company.
    if (!(await this.db.tenant(actor.companyId, (tx) => tx.project.count({ where: { id: projectId } })))) throw notFound();
    if (!actor.access.can(rule.permission, projectId)) throw forbidden();
    return true;
  }

  private async authenticate(request: AppRequest): Promise<Actor> {
    const [scheme, token] = (request.get('authorization') ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw unauthorized();
    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token, { algorithms: ['HS256'] });
    } catch {
      throw unauthorized('TOKEN_EXPIRED', 'The access token is invalid or expired');
    }
    return this.db.tenant(payload.cid, async (tx) => {
      const session = await tx.session.findFirst({
        where: { id: payload.sid, userId: payload.sub, revokedAt: null, expiresAt: { gt: new Date() } },
        include: { user: { include: { company: true } } },
      });
      if (!session || session.user.status !== 'ACTIVE' || session.user.company.status !== 'ACTIVE') {
        throw unauthorized('SESSION_ENDED', 'Your session has ended');
      }
      return {
        id: session.userId,
        companyId: payload.cid,
        sessionId: session.id,
        isPlatformAdmin: session.user.isPlatformAdmin,
        access: await loadAccess(tx, session.userId),
      };
    });
  }
}
