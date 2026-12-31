import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isCompanyOnly, isPermission } from '../../access/catalog';
import { loadAccess } from '../../access/load-access';
import { pagePermissions, readPages } from '../../access/pages';
import { OWNER_ROLE } from '../../access/role-templates';
import { audit, securityEvent } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { Page, paging, sortField } from '../../common/pagination';
import type { Actor, Client } from '../../common/request';
import { PasswordLinks } from '../auth/password-reset';
import { hashPassword, randomToken } from '../auth/passwords';
import { CreateUserDto, OverrideDto, SetAccessDto, SetOverridesDto, UpdateUserDto, UserQuery } from './dto';

const WITH_ROLES = { roles: { include: { role: true } }, department: true } satisfies Prisma.UserInclude;
type UserRow = Prisma.UserGetPayload<{ include: typeof WITH_ROLES }>;

// The password hash and lock counters never leave the service.
const present = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  firstName: u.firstName,
  lastName: u.lastName,
  phone: u.phone,
  language: u.language,
  status: u.status,
  department: u.department ? { id: u.department.id, name: u.department.name } : null,
  roles: u.roles.map((r) => ({ id: r.role.id, key: r.role.key, name: r.role.name })),
  lastLoginAt: u.lastLoginAt,
  restricted: readPages(u.pages) !== null,
  createdAt: u.createdAt,
});

@Injectable()
export class UsersService {
  constructor(private readonly db: Database, private readonly links: PasswordLinks) {}

  list(actor: Actor, q: UserQuery): Promise<Page<ReturnType<typeof present>>> {
    const contains = q.search ? { contains: q.search, mode: 'insensitive' as const } : undefined;
    const where: Prisma.UserWhereInput = {
      status: q.status,
      ...(contains && { OR: [{ firstName: contains }, { lastName: contains }, { email: contains }] }),
    };
    const sort = sortField(q.sort, ['lastName', 'email', 'createdAt', 'lastLoginAt'] as const, 'lastName');
    return this.db.tenant(actor.companyId, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.user.findMany({ where, include: WITH_ROLES, orderBy: [{ [sort]: q.order }, { id: 'asc' }], ...paging(q) }),
        tx.user.count({ where }),
      ]);
      return { items: rows.map(present), total, page: q.page, pageSize: q.pageSize };
    });
  }

  get(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => present(await this.find(tx, id)));
  }

  async create(actor: Actor, dto: CreateUserDto, client: Client) {
    if (dto.roleIds.length && !actor.access.can('users.assign')) throw forbidden();
    const passwordHash = await hashPassword(randomToken()); // unusable until the invitee sets one
    const { roleIds, ...fields } = dto;
    const { user, mail } = await this.db.tenant(actor.companyId, async (tx) => {
      await this.assertAssignable(tx, actor, roleIds);
      const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const created = await tx.user.create({
        data: { ...fields, language: fields.language ?? company.language, companyId: actor.companyId, passwordHash },
      });
      await tx.userRole.createMany({ data: roleIds.map((roleId) => ({ companyId: actor.companyId, userId: created.id, roleId })) });
      await audit(tx, actor, client, { action: 'users.create', entityType: 'user', entityId: created.id, after: { ...fields, roleIds } });
      return { user: present(await this.find(tx, created.id)), mail: await this.links.issue(tx, created, 'invite') };
    });
    return { ...user, invitationSent: await this.links.send(mail) };
  }

  update(actor: Actor, id: string, dto: UpdateUserDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = present(await this.assertManageable(tx, actor, id, { allowSelf: true }));
      await tx.user.update({ where: { id }, data: dto });
      await audit(tx, actor, client, { action: 'users.update', entityType: 'user', entityId: id, before, after: dto });
      return present(await this.find(tx, id));
    });
  }

  setStatus(actor: Actor, id: string, status: 'ACTIVE' | 'DISABLED', client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const user = await this.assertManageable(tx, actor, id);
      if (status === 'DISABLED') {
        await this.assertNotLastOwner(tx, user);
        await this.endSessions(tx, id, 'ACCOUNT_DISABLED');
      }
      await tx.user.update({ where: { id }, data: { status, failedLoginCount: 0, lockedUntil: null } });
      await audit(tx, actor, client, {
        action: status === 'ACTIVE' ? 'users.activate' : 'users.deactivate',
        entityType: 'user', entityId: id, before: { status: user.status }, after: { status },
      });
      return present(await this.find(tx, id));
    });
  }

  async revokeSessions(actor: Actor, id: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await this.assertManageable(tx, actor, id);
      await this.endSessions(tx, id, 'REVOKED_BY_ADMIN');
      await securityEvent(tx, client, { type: 'SESSIONS_REVOKED_BY_ADMIN', companyId: actor.companyId, userId: id });
      await audit(tx, actor, client, { action: 'users.revoke_sessions', entityType: 'user', entityId: id });
    });
  }

  async resendInvitation(actor: Actor, id: string, client: Client): Promise<{ invitationSent: boolean }> {
    const mail = await this.db.tenant(actor.companyId, async (tx) => {
      const user = await this.assertManageable(tx, actor, id);
      if (user.status !== 'ACTIVE') throw conflict('USER_DISABLED', 'Activate the account first');
      await audit(tx, actor, client, { action: 'users.send_password_link', entityType: 'user', entityId: id });
      return this.links.issue(tx, user, 'invite');
    });
    return { invitationSent: await this.links.send(mail) };
  }

  setRoles(actor: Actor, id: string, roleIds: string[], client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const user = await this.assertManageable(tx, actor, id);
      const current = user.roles.map((r) => r.roleId);
      // Both adding and removing need the actor to hold what the role grants.
      const changed = [...roleIds.filter((r) => !current.includes(r)), ...current.filter((r) => !roleIds.includes(r))];
      await this.assertAssignable(tx, actor, changed);
      if (!user.roles.some((r) => r.role.key === OWNER_ROLE && roleIds.includes(r.roleId))) await this.assertNotLastOwner(tx, user);
      await tx.userRole.deleteMany({ where: { userId: id } });
      await tx.userRole.createMany({ data: roleIds.map((roleId) => ({ companyId: actor.companyId, userId: id, roleId })) });
      await audit(tx, actor, client, { action: 'users.set_roles', entityType: 'user', entityId: id, before: { roleIds: current }, after: { roleIds } });
      return present(await this.find(tx, id));
    });
  }

  overrides(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.find(tx, id);
      return tx.permissionOverride.findMany({ where: { userId: id }, select: { permission: true, effect: true, projectId: true } });
    });
  }

  async setOverrides(actor: Actor, id: string, dto: SetOverridesDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const user = await this.assertManageable(tx, actor, id);
      if (user.roles.some((r) => r.role.key === OWNER_ROLE)) throw conflict('OWNER_PROTECTED', 'Company owners cannot be restricted');
      const before = await tx.permissionOverride.findMany({ where: { userId: id }, select: { permission: true, effect: true, projectId: true } });

      // Removing a DENY grants access too, so old and new entries are both checked.
      const touched: OverrideDto[] = [
        ...dto.overrides,
        ...before.flatMap((o) => (isPermission(o.permission) ? [{ ...o, permission: o.permission }] : [])),
      ];
      for (const o of touched) {
        if (o.projectId && isCompanyOnly(o.permission)) throw badRequest('NOT_PROJECT_PERMISSION', `${o.permission} cannot be limited to a project`);
        const held = o.projectId ? actor.access.can(o.permission, o.projectId) : actor.access.holdsEverywhere(o.permission);
        if (!held) throw forbidden('ESCALATION', 'You cannot change a permission you do not hold');
      }
      await tx.permissionOverride.deleteMany({ where: { userId: id } });
      await tx.permissionOverride.createMany({
        data: dto.overrides.map((o) => ({
          companyId: actor.companyId, userId: id, createdById: actor.id,
          permission: o.permission, effect: o.effect, projectId: o.projectId ?? null,
        })),
      });
      await audit(tx, actor, client, { action: 'permissions.set_overrides', entityType: 'user', entityId: id, before: { overrides: before }, after: { overrides: dto.overrides } });
    });
  }

  access(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const user = await this.find(tx, id);
      return { owner: user.roles.some((r) => r.role.key === OWNER_ROLE), pages: readPages(user.pages) };
    });
  }

  async setAccess(actor: Actor, id: string, dto: SetAccessDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const user = await this.assertManageable(tx, actor, id);
      if (user.roles.some((r) => r.role.key === OWNER_ROLE)) throw conflict('OWNER_PROTECTED', 'Company owners cannot be restricted');
      const pages = Object.fromEntries(dto.pages.map((p) => [p.page, p.amounts]));
      if (!pagePermissions(pages).every((p) => actor.access.holdsEverywhere(p))) throw forbidden('ESCALATION', 'You cannot give access you do not hold');
      await tx.user.update({ where: { id }, data: { pages } });
      await audit(tx, actor, client, { action: 'permissions.set_access', entityType: 'user', entityId: id, before: { pages: readPages(user.pages) }, after: { pages } });
    });
  }

  private async find(tx: Tx, id: string): Promise<UserRow> {
    const user = await tx.user.findUnique({ where: { id }, include: WITH_ROLES });
    if (!user) throw notFound();
    return user;
  }

  /** Blocks acting on yourself and on anyone holding more access than you. */
  private async assertManageable(tx: Tx, actor: Actor, id: string, options: { allowSelf?: boolean } = {}): Promise<UserRow> {
    const user = await this.find(tx, id);
    if (id === actor.id) {
      if (options.allowSelf) return user;
      throw forbidden('SELF_CHANGE', 'You cannot do this to your own account');
    }
    if ((user.isPlatformAdmin && !actor.isPlatformAdmin) || !actor.access.covers(await loadAccess(tx, id))) {
      throw forbidden('ESCALATION', 'This user has more access than you');
    }
    return user;
  }

  private async assertAssignable(tx: Tx, actor: Actor, roleIds: string[]): Promise<void> {
    const roles = await tx.role.findMany({ where: { id: { in: roleIds } }, include: { permissions: true } });
    if (roles.length !== roleIds.length) throw badRequest('UNKNOWN_ROLE', 'One of the roles does not exist');
    for (const role of roles) {
      if (role.scope !== 'COMPANY') throw badRequest('PROJECT_ROLE', `${role.name} can only be assigned inside a project`);
      if (role.key === 'super_admin' && !actor.isPlatformAdmin) throw forbidden('ESCALATION', 'Only a platform administrator can assign Super Admin');
      if (!role.permissions.every((p) => isPermission(p.permission) && actor.access.holdsEverywhere(p.permission))) {
        throw forbidden('ESCALATION', `You cannot manage the role ${role.name}: it grants more than you hold`);
      }
    }
  }

  private async assertNotLastOwner(tx: Tx, user: UserRow): Promise<void> {
    if (!user.roles.some((r) => r.role.key === OWNER_ROLE)) return;
    // Lock the owner role so two concurrent removals cannot both pass this count.
    await tx.$queryRaw`SELECT id FROM roles WHERE key = ${OWNER_ROLE} FOR UPDATE`;
    const others = await tx.userRole.count({
      where: { role: { key: OWNER_ROLE }, userId: { not: user.id }, user: { status: 'ACTIVE' } },
    });
    if (!others) throw conflict('LAST_OWNER', 'The company must keep at least one active owner');
  }

  private async endSessions(tx: Tx, userId: string, reason: string): Promise<void> {
    await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: reason } });
  }
}
