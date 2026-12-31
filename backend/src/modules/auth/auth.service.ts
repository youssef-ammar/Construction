import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { AccessTokenPayload } from '../../access/access.guard';
import { loadAccess } from '../../access/load-access';
import { OWNER_ROLE } from '../../access/role-templates';
import { audit, securityEvent } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { badRequest, notFound, unauthorized } from '../../common/errors';
import type { Actor, Client } from '../../common/request';
import { Storage } from '../../common/storage';
import { ChangePasswordDto, UpdateProfileDto } from './dto';
import { PasswordLinks } from './password-reset';
import { hashPassword, randomToken, sha256, verifyPassword } from './passwords';

export const SESSION_DAYS = 14;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

const badCredentials = () => unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect');
export const sessionEnded = () => unauthorized('SESSION_ENDED', 'Your session has ended');

/** The account that holds the password: itself, or the primary of a linked one. */
export const loginId = (user: { id: string; primaryUserId: string | null }): string => user.primaryUserId ?? user.id;

/** The same person's accounts in all their companies. Needs `Database.system`. */
export async function accountsOf(tx: Tx, user: { id: string; primaryUserId: string | null }): Promise<string[]> {
  const id = loginId(user);
  return (await tx.user.findMany({ where: { OR: [{ id }, { primaryUserId: id }] }, select: { id: true } })).map((u) => u.id);
}

@Injectable()
export class AuthService {
  /** Verified when the email is unknown, so response time does not reveal which accounts exist. */
  private readonly dummyHash = hashPassword(randomToken());

  constructor(
    private readonly db: Database,
    private readonly jwt: JwtService,
    private readonly links: PasswordLinks,
    private readonly storage: Storage,
  ) {}

  async login(email: string, password: string, client: Client): Promise<Tokens> {
    const user = await this.db.system((tx) => tx.user.findFirst({ where: { email, primaryUserId: null }, include: { company: true } }));
    const valid = await verifyPassword(user?.passwordHash ?? (await this.dummyHash), password);
    const locked = !!user?.lockedUntil && user.lockedUntil > new Date();

    // Failures are returned, not thrown, inside the transaction so the counter and event are committed.
    const tokens = await this.db.system(async (tx) => {
      if (!user || !valid || locked || user.status !== 'ACTIVE' || user.company.status !== 'ACTIVE') {
        if (user && !valid && !locked) {
          const { failedLoginCount } = await tx.user.update({
            where: { id: user.id },
            data: { failedLoginCount: { increment: 1 } },
          });
          if (failedLoginCount >= MAX_FAILURES) {
            await tx.user.update({
              where: { id: user.id },
              data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) },
            });
            await securityEvent(tx, client, { type: 'ACCOUNT_LOCKED', companyId: user.companyId, userId: user.id, email });
          }
        }
        await securityEvent(tx, client, { type: 'LOGIN_FAILED', companyId: user?.companyId, userId: user?.id, email });
        return null;
      }
      await tx.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
      const session = await tx.session.create({
        data: {
          companyId: user.companyId,
          userId: user.id,
          ip: client.ip,
          userAgent: client.userAgent,
          lastUsedAt: new Date(),
          expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
        },
      });
      await securityEvent(tx, client, { type: 'LOGIN_SUCCESS', companyId: user.companyId, userId: user.id, email });
      return this.issue(tx, session);
    });
    if (!tokens) throw badCredentials();
    return tokens;
  }

  async refresh(token: string | undefined, client: Client): Promise<Tokens> {
    if (!token) throw sessionEnded();
    const tokens = await this.db.system(async (tx) => {
      const stored = await tx.refreshToken.findUnique({
        where: { tokenHash: sha256(token) },
        include: { session: { include: { user: { include: { company: true } } } } },
      });
      if (!stored) return null;
      const { session } = stored;
      const { user } = session;
      // The conditional update makes "spend once" atomic when two requests race.
      const spent = await tx.refreshToken.updateMany({ where: { id: stored.id, usedAt: null }, data: { usedAt: new Date() } });
      if (spent.count === 0) {
        await tx.session.updateMany({ where: { id: session.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'TOKEN_REUSE' } });
        await securityEvent(tx, client, { type: 'REFRESH_TOKEN_REUSE', companyId: user.companyId, userId: user.id });
        return null;
      }
      const now = new Date();
      if (session.revokedAt || session.expiresAt <= now || stored.expiresAt <= now || user.status !== 'ACTIVE' || user.company.status !== 'ACTIVE') {
        return null;
      }
      await tx.session.update({ where: { id: session.id }, data: { lastUsedAt: now, ip: client.ip } });
      return this.issue(tx, session);
    });
    if (!tokens) throw sessionEnded();
    return tokens;
  }

  async logout(token: string | undefined, client: Client): Promise<void> {
    if (!token) return;
    await this.db.system(async (tx) => {
      const stored = await tx.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { session: true } });
      if (!stored || stored.session.revokedAt) return;
      await tx.session.update({ where: { id: stored.sessionId }, data: { revokedAt: new Date(), revokedReason: 'LOGOUT' } });
      await securityEvent(tx, client, { type: 'LOGOUT', companyId: stored.companyId, userId: stored.session.userId });
    });
  }

  async forgotPassword(email: string, client: Client): Promise<void> {
    const mail = await this.db.system(async (tx) => {
      const user = await tx.user.findFirst({ where: { email, primaryUserId: null } });
      await securityEvent(tx, client, { type: 'PASSWORD_RESET_REQUESTED', companyId: user?.companyId, userId: user?.id, email });
      return user?.status === 'ACTIVE' ? this.links.issue(tx, user, 'reset') : null;
    });
    // Not awaited: waiting for SMTP only for real accounts would leak their existence through timing.
    if (mail) void this.links.send(mail);
  }

  async resetPassword(token: string, password: string, client: Client): Promise<void> {
    const passwordHash = await hashPassword(password);
    const done = await this.db.system(async (tx) => {
      const stored = await tx.passwordResetToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
      if (!stored || stored.expiresAt <= new Date() || stored.user.status !== 'ACTIVE') return false;
      const spent = await tx.passwordResetToken.updateMany({ where: { id: stored.id, usedAt: null }, data: { usedAt: new Date() } });
      if (spent.count === 0) return false;
      const accounts = await accountsOf(tx, stored.user);
      await tx.user.update({ where: { id: loginId(stored.user) }, data: { passwordHash, failedLoginCount: 0, lockedUntil: null } });
      await tx.session.updateMany({ where: { userId: { in: accounts }, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'PASSWORD_RESET' } });
      await securityEvent(tx, client, { type: 'PASSWORD_RESET', companyId: stored.companyId, userId: stored.userId });
      return true;
    });
    if (!done) throw badRequest('INVALID_RESET_TOKEN', 'This link is invalid or has expired');
  }

  async changePassword(actor: Actor, dto: ChangePasswordDto, client: Client): Promise<void> {
    // The password belongs to the login account, which may be in another of this person's companies.
    const user = await this.db.system(async (tx) => {
      const own = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
      return tx.user.findUniqueOrThrow({ where: { id: loginId(own) } });
    });
    if (!(await verifyPassword(user.passwordHash, dto.currentPassword))) {
      throw badRequest('WRONG_PASSWORD', 'The current password is incorrect');
    }
    const passwordHash = await hashPassword(dto.newPassword);
    await this.db.system(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await tx.session.updateMany({
        where: { userId: { in: await accountsOf(tx, user) }, revokedAt: null, id: { not: actor.sessionId } },
        data: { revokedAt: new Date(), revokedReason: 'PASSWORD_CHANGED' },
      });
      await securityEvent(tx, client, { type: 'PASSWORD_CHANGED', companyId: actor.companyId, userId: actor.id });
    });
  }

  me(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: actor.id },
        include: { company: true, roles: { include: { role: true } } },
      });
      const access = await loadAccess(tx, user.id);
      return {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phone,
        language: user.language,
        hasAvatar: !!user.avatarKey,
        isPlatformAdmin: user.isPlatformAdmin,
        company: { id: user.companyId, name: user.company.name, currency: user.company.currency, hasLogo: !!user.company.logoKey },
        roles: user.roles.map((r) => r.role.name),
        isOwner: user.roles.some((r) => r.role.key === OWNER_ROLE),
        permissions: access.summary(),
        pages: access.pages,
      };
    });
  }

  async updateProfile(actor: Actor, dto: UpdateProfileDto, client: Client): Promise<void> {
    // One person: the name, phone and language follow them into each of their companies.
    await this.db.system(async (tx) => {
      const own = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
      await tx.user.updateMany({ where: { id: { in: await accountsOf(tx, own) } }, data: dto });
      await audit(tx, actor, client, { action: 'profile.update', entityType: 'user', entityId: actor.id, after: dto });
    });
  }

  async setAvatar(actor: Actor, file: { buffer: Buffer } | undefined): Promise<void> {
    const key = await this.storage.saveImage(actor.companyId, file);
    const previous = await this.db.tenant(actor.companyId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: actor.id } });
      await tx.user.update({ where: { id: actor.id }, data: { avatarKey: key } });
      return user.avatarKey;
    });
    await this.storage.remove(previous);
  }

  async avatar(actor: Actor) {
    const user = await this.db.tenant(actor.companyId, (tx) => tx.user.findUniqueOrThrow({ where: { id: actor.id } }));
    return this.storage.read(user.avatarKey);
  }

  async sessions(actor: Actor) {
    const list = await this.db.tenant(actor.companyId, (tx) =>
      tx.session.findMany({ where: { userId: actor.id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastUsedAt: 'desc' } }),
    );
    return list.map((s) => ({
      id: s.id, ip: s.ip, userAgent: s.userAgent, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, current: s.id === actor.sessionId,
    }));
  }

  async revokeSession(actor: Actor, id: string, client: Client): Promise<void> {
    const count = await this.db.tenant(actor.companyId, async (tx) => {
      const result = await tx.session.updateMany({ where: { id, userId: actor.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'REVOKED_BY_USER' } });
      if (result.count) await securityEvent(tx, client, { type: 'SESSION_REVOKED', companyId: actor.companyId, userId: actor.id });
      return result.count;
    });
    if (!count) throw notFound();
  }

  loginHistory(actor: Actor) {
    return this.db.tenant(actor.companyId, (tx) =>
      tx.securityEvent.findMany({
        where: { userId: actor.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, type: true, ip: true, userAgent: true, createdAt: true },
      }),
    );
  }

  async issue(tx: Tx, session: { id: string; companyId: string; userId: string; expiresAt: Date }): Promise<Tokens> {
    const refreshToken = randomToken();
    await tx.refreshToken.create({
      data: { companyId: session.companyId, sessionId: session.id, tokenHash: sha256(refreshToken), expiresAt: session.expiresAt },
    });
    const payload: AccessTokenPayload = { sub: session.userId, cid: session.companyId, sid: session.id };
    return { accessToken: await this.jwt.signAsync(payload), refreshToken, expiresAt: session.expiresAt };
  }
}
