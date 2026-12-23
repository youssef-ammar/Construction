import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ProjectScope } from '../../access/access-context';
import { isCompanyOnly, isPermission } from '../../access/catalog';
import { audit } from '../../common/audit';
import { todayIn } from '../../common/dates';
import { Database, Tx } from '../../common/database/database';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { paging, sortField } from '../../common/pagination';
import type { Actor, Client } from '../../common/request';
import { AddMemberDto, ProjectDto, ProjectQuery, UpdateProjectDto } from './dto';
import { TRANSITIONS, isApproval } from './status';

const WITH_MANAGER = { manager: true, supervisor: true, client: true } satisfies Prisma.ProjectInclude;
type ProjectRow = Prisma.ProjectGetPayload<{ include: typeof WITH_MANAGER }>;

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
const toDate = (s: string | null | undefined) => (s === undefined ? undefined : s ? new Date(s.slice(0, 10)) : null);

/** Money fields are left out entirely for users without projects.view_financials. */
const present = (actor: Actor, p: ProjectRow) => ({
  id: p.id, reference: p.reference, name: p.name, description: p.description, location: p.location, status: p.status,
  manager: p.manager ? { id: p.manager.id, name: `${p.manager.firstName} ${p.manager.lastName}` } : null,
  supervisor: p.supervisor ? { id: p.supervisor.id, name: `${p.supervisor.firstName} ${p.supervisor.lastName}` } : null,
  client: p.client ? { id: p.client.id, name: p.client.name } : null, projectType: p.projectType, actualEndDate: day(p.actualEndDate),
  startDate: day(p.startDate), expectedEndDate: day(p.expectedEndDate), currency: p.currency, archived: !!p.archivedAt,
  ...(actor.access.can('projects.view_financials', p.id) && {
    contractValue: p.contractValue.toFixed(3),
    initialBudget: p.initialBudget.toFixed(3),
  }),
});

const scopeFilter = (scope: ProjectScope): Prisma.ProjectWhereInput =>
  scope.all ? { id: { notIn: scope.except } } : { id: { in: scope.ids } };

@Injectable()
export class ProjectsService {
  constructor(private readonly db: Database) {}

  list(actor: Actor, q: ProjectQuery) {
    const contains = q.search ? { contains: q.search, mode: 'insensitive' as const } : undefined;
    const where: Prisma.ProjectWhereInput = {
      AND: [
        scopeFilter(actor.access.projectScope('projects.view')),
        { status: q.status, archivedAt: q.archived === 'true' ? { not: null } : null },
        contains ? { OR: [{ name: contains }, { reference: contains }, { location: contains }] } : {},
      ],
    };
    const sort = sortField(q.sort, ['reference', 'name', 'status', 'startDate', 'expectedEndDate'] as const, 'reference');
    return this.db.tenant(actor.companyId, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.project.findMany({ where, include: WITH_MANAGER, orderBy: [{ [sort]: q.order }, { id: 'asc' }], ...paging(q) }),
        tx.project.count({ where }),
      ]);
      return { items: rows.map((p) => present(actor, p)), total, page: q.page, pageSize: q.pageSize };
    });
  }

  get(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => present(actor, await this.find(tx, id)));
  }

  create(actor: Actor, dto: ProjectDto, client: Client) {
    if ((dto.contractValue || dto.initialBudget) && !actor.access.can('projects.view_financials')) throw forbidden();
    this.assertDates(dto.startDate, dto.expectedEndDate);
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.assertActiveUser(tx, dto.managerId);
      await this.assertActiveUser(tx, dto.supervisorId);
      const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const row = await tx.project.create({
        data: {
          ...dto,
          companyId: actor.companyId,
          currency: company.currency,
          managerId: dto.managerId || null,
          supervisorId: dto.supervisorId || null,
          clientId: dto.clientId || null,
          startDate: toDate(dto.startDate),
          expectedEndDate: toDate(dto.expectedEndDate),
        },
        include: WITH_MANAGER,
      });
      await audit(tx, actor, client, { action: 'projects.create', entityType: 'project', entityId: row.id, after: dto });
      return present(actor, row);
    });
  }

  update(actor: Actor, id: string, dto: UpdateProjectDto, client: Client) {
    const touchesMoney = dto.contractValue !== undefined || dto.initialBudget !== undefined;
    if (touchesMoney && !actor.access.can('projects.view_financials', id)) throw forbidden();
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = await this.find(tx, id);
      if (before.archivedAt) throw conflict('ARCHIVED', 'Restore the project before editing it');
      if (dto.status && dto.status !== before.status) {
        if (!TRANSITIONS[before.status].includes(dto.status)) {
          throw conflict('INVALID_TRANSITION', `A project cannot go from ${before.status} to ${dto.status}`);
        }
        if (isApproval(before.status, dto.status) && !actor.access.can('projects.approve', id)) throw forbidden();
      }
      this.assertDates(
        dto.startDate === undefined ? day(before.startDate) : dto.startDate,
        dto.expectedEndDate === undefined ? day(before.expectedEndDate) : dto.expectedEndDate,
      );
      await this.assertActiveUser(tx, dto.managerId);
      await this.assertActiveUser(tx, dto.supervisorId);
      const today = todayIn((await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } })).timezone);
      const row = await tx.project.update({
        where: { id },
        data: {
          ...dto,
          managerId: dto.managerId === undefined ? undefined : dto.managerId || null,
          supervisorId: dto.supervisorId === undefined ? undefined : dto.supervisorId || null,
          clientId: dto.clientId === undefined ? undefined : dto.clientId || null,
          actualEndDate: !dto.status || dto.status === before.status ? undefined : dto.status === 'COMPLETED' ? new Date(today) : null,
          startDate: toDate(dto.startDate),
          expectedEndDate: toDate(dto.expectedEndDate),
        },
        include: WITH_MANAGER,
      });
      // The audit record keeps money values; reading it requires audit.view.
      await audit(tx, actor, client, {
        action: 'projects.update', entityType: 'project', entityId: id,
        before: { status: before.status, name: before.name, contractValue: before.contractValue.toFixed(3), initialBudget: before.initialBudget.toFixed(3) },
        after: dto,
      });
      return present(actor, row);
    });
  }

  setArchived(actor: Actor, id: string, archived: boolean, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const row = await tx.project.update({ where: { id }, data: { archivedAt: archived ? new Date() : null }, include: WITH_MANAGER });
      await audit(tx, actor, client, { action: archived ? 'projects.archive' : 'projects.restore', entityType: 'project', entityId: id });
      return present(actor, row);
    });
  }

  members(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.find(tx, id);
      const rows = await tx.projectMember.findMany({ where: { projectId: id }, include: { user: true, role: true }, orderBy: { createdAt: 'asc' } });
      return rows.map((m) => ({
        id: m.id, userId: m.userId, name: `${m.user.firstName} ${m.user.lastName}`, email: m.user.email, roleId: m.roleId, roleName: m.role.name,
      }));
    });
  }

  /** Choices for the member form, available without company-wide user or role administration. */
  memberOptions(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const [users, roles] = await Promise.all([
        tx.user.findMany({ where: { status: 'ACTIVE', id: { not: actor.id } }, orderBy: { lastName: 'asc' } }),
        tx.role.findMany({ where: { scope: 'PROJECT' }, include: { permissions: true }, orderBy: { name: 'asc' } }),
      ]);
      return {
        users: users.map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`, email: u.email })),
        roles: roles.filter((r) => this.holds(actor, id, r.permissions)).map((r) => ({ id: r.id, name: r.name })),
      };
    });
  }

  async addMember(actor: Actor, id: string, dto: AddMemberDto, client: Client): Promise<void> {
    if (dto.userId === actor.id) throw forbidden('SELF_CHANGE', 'You cannot change your own membership');
    await this.db.tenant(actor.companyId, async (tx) => {
      await this.find(tx, id);
      await this.assertActiveUser(tx, dto.userId);
      const role = await tx.role.findUnique({ where: { id: dto.roleId }, include: { permissions: true } });
      if (!role || role.scope !== 'PROJECT') throw badRequest('UNKNOWN_ROLE', 'Choose a project role');
      if (!this.holds(actor, id, role.permissions)) throw forbidden('ESCALATION', 'This role grants more than you hold on this project');
      await tx.projectMember.create({ data: { companyId: actor.companyId, projectId: id, ...dto } });
      await audit(tx, actor, client, { action: 'projects.add_member', entityType: 'project', entityId: id, after: dto });
    });
  }

  async removeMember(actor: Actor, id: string, memberId: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const member = await tx.projectMember.findFirst({ where: { id: memberId, projectId: id }, include: { role: { include: { permissions: true } } } });
      if (!member) throw notFound();
      if (member.userId === actor.id) throw forbidden('SELF_CHANGE', 'You cannot change your own membership');
      if (!this.holds(actor, id, member.role.permissions)) throw forbidden('ESCALATION', 'This member has more access than you');
      await tx.projectMember.delete({ where: { id: memberId } });
      await audit(tx, actor, client, { action: 'projects.remove_member', entityType: 'project', entityId: id, before: { userId: member.userId, roleId: member.roleId } });
    });
  }

  private holds(actor: Actor, projectId: string, permissions: { permission: string }[]): boolean {
    return permissions
      .map((p) => p.permission)
      .filter(isPermission)
      .filter((p) => !isCompanyOnly(p))
      .every((p) => actor.access.can(p, projectId));
  }

  private async find(tx: Tx, id: string): Promise<ProjectRow> {
    const project = await tx.project.findUnique({ where: { id }, include: WITH_MANAGER });
    if (!project) throw notFound();
    return project;
  }

  private assertDates(start?: string | null, end?: string | null): void {
    if (start && end && end.slice(0, 10) < start.slice(0, 10)) throw badRequest('INVALID_DATES', 'The completion date is before the start date');
  }

  private async assertActiveUser(tx: Tx, id: string | null | undefined): Promise<void> {
    if (id && !(await tx.user.findFirst({ where: { id, status: 'ACTIVE' } }))) throw badRequest('UNKNOWN_USER', 'Choose an active user');
  }
}
