import { Injectable } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, IsUUID, Length, Matches } from 'class-validator';
import { OWNER_ROLE } from '../../access/role-templates';
import { audit, securityEvent } from '../../common/audit';
import { Database } from '../../common/database/database';
import { conflict, notFound } from '../../common/errors';
import type { Actor, Client } from '../../common/request';
import { syncSystemRoles } from '../platform/provisioning';
import { AuthService, Tokens, accountsOf, loginId, sessionEnded } from './auth.service';
import { trim } from './dto';
import { hashPassword, randomToken } from './passwords';

export class NewCompanyDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @Matches(/^[A-Z]{3}$/) currency: string;
}
export class SwitchCompanyDto {
  @IsUUID() companyId: string;
}

/**
 * One person's companies. Each company has its own account for them, linked to the one they sign in
 * with, so roles, row-level security and the audit trail work in every company as they always did.
 */
@Injectable()
export class OwnCompanies {
  constructor(private readonly db: Database, private readonly auth: AuthService) {}

  list(actor: Actor) {
    return this.db.system(async (tx) => {
      const own = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
      const accounts = await tx.user.findMany({
        where: { id: { in: await accountsOf(tx, own) }, status: 'ACTIVE', company: { status: 'ACTIVE' } },
        include: { company: true },
      });
      return accounts
        .map(({ company: c }) => ({ id: c.id, name: c.name, currency: c.currency, current: c.id === actor.companyId }))
        .sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  /** A new company owned by the caller, with the settings of the one they are in. */
  async create(actor: Actor, dto: NewCompanyDto, client: Client): Promise<{ id: string }> {
    // Never used: this account cannot sign in by itself.
    const passwordHash = await hashPassword(randomToken());
    return this.db.system(async (tx) => {
      const own = await tx.user.findUniqueOrThrow({ where: { id: actor.id }, include: { company: true } });
      const login = await tx.user.findUniqueOrThrow({ where: { id: loginId(own) }, include: { linked: { include: { company: true } }, company: true } });
      const taken = [login, ...login.linked].some((u) => u.company.name.toLowerCase() === dto.name.toLowerCase());
      if (taken) throw conflict('DUPLICATE', 'You already have a company with this name');
      const company = await tx.company.create({
        data: { name: dto.name, currency: dto.currency, timezone: own.company.timezone, language: own.company.language },
      });
      const roles = await syncSystemRoles(tx, company.id);
      const user = await tx.user.create({
        data: {
          companyId: company.id, primaryUserId: login.id, email: login.email, passwordHash, firstName: own.firstName, lastName: own.lastName,
          phone: own.phone, language: own.language, isPlatformAdmin: login.isPlatformAdmin,
        },
      });
      await tx.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: roles.get(OWNER_ROLE) as string } });
      await audit(tx, actor, client, { action: 'platform.create_company', entityType: 'company', entityId: company.id, after: { name: dto.name } });
      return { id: company.id };
    }, 60_000);
  }

  /** Ends this session and opens one in the other company, valid no longer than the first was. */
  switch(actor: Actor, companyId: string, client: Client): Promise<Tokens> {
    return this.db.system(async (tx) => {
      const own = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
      const login = await tx.user.findUniqueOrThrow({ where: { id: loginId(own) } });
      const target = await tx.user.findFirst({
        where: { id: { in: await accountsOf(tx, own) }, companyId, status: 'ACTIVE', company: { status: 'ACTIVE' } },
      });
      if (!target || login.status !== 'ACTIVE') throw notFound();
      const current = await tx.session.findUniqueOrThrow({ where: { id: actor.sessionId } });
      const { count } = await tx.session.updateMany({ where: { id: current.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'COMPANY_SWITCHED' } });
      if (!count) throw sessionEnded();
      const session = await tx.session.create({
        data: { companyId, userId: target.id, ip: client.ip, userAgent: client.userAgent, lastUsedAt: new Date(), expiresAt: current.expiresAt },
      });
      await securityEvent(tx, client, { type: 'COMPANY_SWITCHED', companyId, userId: target.id });
      return this.auth.issue(tx, session);
    });
  }
}
