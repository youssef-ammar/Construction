import { spending, sum } from '../money/totals';
import { Controller, Get, Injectable } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import type { ProjectScope } from '../../access/access-context';
import { Authenticated } from '../../access/decorators';
import { Database, Tx } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { companyToday, fullName } from '../../common/lookups';
import { Actor, CurrentActor } from '../../common/request';
import { weightedProgress } from '../planning/progress';
import { taskVisibility } from '../tasks/tasks';

export interface PendingItem {
  type: 'daily_report' | 'phase_progress' | 'task' | 'leave' | 'timesheet';
  id: string;
  projectId: string | null;
  title: string;
  by: string | null;
}

const inScope = (scope: ProjectScope): Prisma.ProjectWhereInput => (scope.all ? { id: { notIn: scope.except } } : { id: { in: scope.ids } });

@Injectable()
export class DashboardService {
  constructor(private readonly db: Database) {}

  approvals(actor: Actor): Promise<PendingItem[]> {
    return this.db.tenant(actor.companyId, (tx) => this.pending(tx, actor));
  }

  /** Every figure is computed from records the caller may see; absent means not permitted. */
  summary(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const today = await companyToday(tx, actor.companyId);
      const soon = fromDay(addDays(today, 14));
      const projects = await tx.project.findMany({
        where: { AND: [inScope(actor.access.projectScope('projects.view')), { archivedAt: null }] },
        include: { phases: true },
        orderBy: { reference: 'asc' },
      });
      const ids = projects.map((p) => p.id);
      const byStatus = new Map<string, number>();
      projects.forEach((p) => byStatus.set(p.status, (byStatus.get(p.status) ?? 0) + 1));
      const finished = ['COMPLETED', 'CANCELLED'];
      const delayed = projects.filter((p) => p.status === 'DELAYED' || (!finished.includes(p.status) && p.expectedEndDate && toDay(p.expectedEndDate)! < today));

      const budgets = new Map<string, Prisma.Decimal>();
      for (const p of projects) {
        const approved = !['PLANNING', 'PENDING_APPROVAL', 'CANCELLED'].includes(p.status);
        if (approved && actor.access.can('projects.view_financials', p.id)) {
          budgets.set(p.currency, (budgets.get(p.currency) ?? new Prisma.Decimal(0)).plus(p.initialBudget));
        }
      }

      const taskProjects = ids.filter((id) => actor.access.can('tasks.view', id));
      const visibleTasks: Prisma.TaskWhereInput = {
        OR: taskProjects.map((id) => taskVisibility(actor, id)),
        status: { notIn: ['APPROVED', 'COMPLETED', 'CANCELLED'] },
      };
      const [overdue, upcomingTasks, milestones] = await Promise.all([
        tx.task.count({ where: { AND: [visibleTasks, { dueDate: { lt: fromDay(today) } }] } }),
        tx.task.findMany({ where: { AND: [visibleTasks, { dueDate: { gte: fromDay(today), lte: soon } }] }, orderBy: { dueDate: 'asc' }, take: 10 }),
        tx.milestone.findMany({ where: { projectId: { in: ids }, completedAt: null, dueDate: { lte: soon } }, orderBy: { dueDate: 'asc' }, take: 10 }),
      ]);

      const names = new Map(projects.map((p) => [p.id, p.name]));
      const funded = projects.filter((p) => actor.access.can('projects.view_financials', p.id));
      const fundedIds = funded.map((p) => p.id);
      const [lines, payments] = await Promise.all([spending(tx, fundedIds), tx.payment.findMany({ where: { projectId: { in: fundedIds }, direction: 'IN', voidedAt: null } })]);
      const money = funded.map((p) => ({
        id: p.id, name: p.name, currency: p.currency, budget: p.initialBudget.toFixed(3),
        spent: sum(lines.filter((l) => l.projectId === p.id).map((l) => l.amount)).toFixed(3),
        received: sum(payments.filter((x) => x.projectId === p.id).map((x) => x.amount)).toFixed(3),
        overBudget: sum(lines.filter((l) => l.projectId === p.id).map((l) => l.amount)).gt(p.initialBudget),
      }));
      return {
        projects: {
          total: projects.length,
          active: byStatus.get('ACTIVE') ?? 0,
          completed: byStatus.get('COMPLETED') ?? 0,
          delayed: delayed.length,
          byStatus: [...byStatus].map(([status, count]) => ({ status, count })),
          progress: projects
            .filter((p) => !finished.includes(p.status) && p.phases.length)
            .slice(0, 10)
            .map((p) => ({ id: p.id, name: p.name, progress: weightedProgress(p.phases) ?? 0 })),
        },
        ...(money.length && { money }),
        ...(budgets.size && { approvedBudgets: [...budgets].map(([currency, total]) => ({ currency, total: total.toFixed(3) })) }),
        ...(actor.access.can('employees.view') && { activeEmployees: await tx.employee.count({ where: { status: 'ACTIVE' } }) }),
        overdueTasks: overdue,
        deadlines: [
          ...upcomingTasks.map((t) => ({ kind: 'task', title: t.title, date: toDay(t.dueDate)!, projectId: t.projectId, project: names.get(t.projectId)! })),
          ...milestones.map((m) => ({ kind: 'milestone', title: m.name, date: toDay(m.dueDate)!, projectId: m.projectId, project: names.get(m.projectId)! })),
        ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 10),
        pending: (await this.pending(tx, actor)).length,
        ...(actor.access.can('audit.view') && {
          recent: await this.recent(tx),
        }),
      };
    });
  }

  private async recent(tx: Tx) {
    const rows = await tx.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
    const users = await tx.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.actorId ? [r.actorId] : [])) } } });
    return rows.map((r) => {
      const user = users.find((u) => u.id === r.actorId);
      return { id: r.id, action: r.action, by: user ? fullName(user) : null, at: r.createdAt };
    });
  }

  private async pending(tx: Tx, actor: Actor): Promise<PendingItem[]> {
    const [reports, measurements, tasks, leave, sheets] = await Promise.all([
      tx.dailyReport.findMany({ where: { status: 'SUBMITTED' }, include: { author: true, project: true } }),
      tx.phaseMeasurement.findMany({ where: { status: 'PENDING' }, include: { submittedBy: true, phase: { include: { project: true } } } }),
      tx.task.findMany({ where: { status: 'PENDING_REVIEW' }, include: { assignees: { include: { user: true } } } }),
      tx.leaveRequest.findMany({ where: { status: 'PENDING' }, include: { employee: { include: { assignments: true } } } }),
      tx.timesheet.findMany({ where: { status: 'SUBMITTED' }, include: { employee: true, entries: true } }),
    ]);
    const can = actor.access.can.bind(actor.access);
    return [
      ...reports
        .filter((r) => r.authorId !== actor.id && can('daily_reports.approve', r.projectId))
        .map((r): PendingItem => ({ type: 'daily_report', id: r.id, projectId: r.projectId, title: `${r.project.name} · ${toDay(r.reportDate)}`, by: fullName(r.author) })),
      ...measurements
        .filter((m) => m.submittedById !== actor.id && can('projects.approve', m.phase.projectId))
        .map((m): PendingItem => ({ type: 'phase_progress', id: m.id, projectId: m.phase.projectId, title: `${m.phase.project.name} · ${m.phase.name} · ${m.progress}%`, by: fullName(m.submittedBy) })),
      ...tasks
        .filter((t) => can('tasks.approve', t.projectId) && !t.assignees.some((a) => a.userId === actor.id))
        .map((t): PendingItem => ({ type: 'task', id: t.id, projectId: t.projectId, title: t.title, by: t.assignees.map((a) => fullName(a.user)).join(', ') || null })),
      ...leave
        .filter((l) => l.employee.userId !== actor.id && l.requestedById !== actor.id &&
          (can('attendance.approve') || l.employee.assignments.some((a) => can('attendance.approve', a.projectId))))
        .map((l): PendingItem => ({ type: 'leave', id: l.id, projectId: null, title: `${l.type} · ${toDay(l.startDate)} → ${toDay(l.endDate)}`, by: fullName(l.employee) })),
      ...sheets
        .filter((s) => s.employee.userId !== actor.id && s.entries.every((e) => can('attendance.approve', e.projectId)))
        .map((s): PendingItem => ({ type: 'timesheet', id: s.id, projectId: null, title: toDay(s.weekStart)!, by: fullName(s.employee) })),
    ];
  }
}

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller()
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** Open to any signed-in user; the content is filtered by their permissions. */
  @Authenticated() @Get('dashboard')
  summary(@CurrentActor() a: Actor) { return this.dashboard.summary(a); }

  @Authenticated() @Get('approvals')
  approvals(@CurrentActor() a: Actor) { return this.dashboard.approvals(a); }
}
