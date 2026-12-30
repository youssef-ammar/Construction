import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { IsDateString } from 'class-validator';
import { RequirePermission } from '../../access/decorators';
import { Database } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { badRequest } from '../../common/errors';
import { companyToday } from '../../common/lookups';
import { Actor, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { paidOf, worksByProject } from '../money/ledger';
import { sum } from '../money/totals';
import { PayrollService } from '../payroll/payroll';
import { TreasuryService } from '../treasury/treasury';
import { postCharges } from '../money/recurring';

export class PeriodDto {
  @Optional() @IsDateString() from?: string;
  @Optional() @IsDateString() to?: string;
}

export type Spending = 'SUPPLIERS' | 'SUBCONTRACTORS' | 'EMPLOYEES' | 'OTHER';
export interface Urgent {
  kind: 'SHORTFALL' | 'WAGES' | 'PAY' | 'RECEIVE' | 'COLLECT';
  /** Who, or which project. */
  label: string | null;
  amount: string;
  date: string | null;
  late: boolean;
  projectId: string | null;
}

/** Bills and cheques this close to their date are already worth a look. */
const SOON_DAYS = 7;
const SHOWN = 8;
const money = (d: Prisma.Decimal) => d.toFixed(3);
const zero = new Prisma.Decimal(0);

const kindOf = (p: { employeeId: string | null; expense: { category: string } | null }): Spending => {
  if (p.employeeId || p.expense?.category === 'LABOUR') return 'EMPLOYEES';
  if (p.expense?.category === 'MATERIALS') return 'SUPPLIERS';
  return p.expense?.category === 'SUBCONTRACTOR' ? 'SUBCONTRACTORS' : 'OTHER';
};

/** The owner's first look: what came in, what went out, and what cannot wait. */
@Injectable()
export class OverviewService {
  constructor(private readonly db: Database, private readonly treasury: TreasuryService, private readonly payroll: PayrollService) {}

  async overview(actor: Actor, period: PeriodDto) {
    const moved = await this.moved(actor, period);
    const all = await this.urgent(actor);
    return { ...moved, urgent: all.slice(0, SHOWN), more: Math.max(0, all.length - SHOWN) };
  }

  private moved(actor: Actor, period: PeriodDto) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await postCharges(tx, actor.companyId);
      const today = await companyToday(tx, actor.companyId);
      const from = period.from?.slice(0, 10) ?? `${today.slice(0, 7)}-01`;
      const to = period.to?.slice(0, 10) ?? today;
      if (to < from) throw badRequest('INVALID_DATES', 'The end date is before the start date');
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const rows = await tx.payment.findMany({
        where: { voidedAt: null, date: { gte: fromDay(from), lte: fromDay(to) }, OR: [{ projectId: null }, { project: { currency } }] },
        include: { expense: true, project: true },
      });
      const total = (list: typeof rows) => sum(list.map((p) => p.amount));
      const received = rows.filter((p) => p.direction === 'IN');
      const paid = rows.filter((p) => p.direction === 'OUT');
      const projects = [...new Map(received.flatMap((p) => (p.project ? [[p.project.id, p.project.name] as const] : [])))]
        .map(([id, name]) => ({ id, name, total: total(received.filter((p) => p.projectId === id)) }))
        .sort((a, b) => b.total.comparedTo(a.total));
      const kinds: Spending[] = ['SUPPLIERS', 'SUBCONTRACTORS', 'EMPLOYEES', 'OTHER'];
      return {
        currency, from, to,
        in: { total: money(total(received)), projects: projects.map((p) => ({ ...p, total: money(p.total) })), other: money(total(received.filter((p) => !p.projectId))) },
        out: { total: money(total(paid)), kinds: kinds.map((kind) => ({ kind, total: money(total(paid.filter((p) => kindOf(p) === kind))) })) },
        balance: money(total(received).minus(total(paid))),
      };
    });
  }

  /** As of today, whatever the period: late things first, then money to collect, then what is close. */
  private async urgent(actor: Actor): Promise<Urgent[]> {
    const wages = actor.access.can('employees.manage_salary') ? new Prisma.Decimal((await this.payroll.overview(actor)).totals.dueNow) : zero;
    const forecast = await this.treasury.forecast(actor);
    const soon = addDays(forecast.today, SOON_DAYS);
    const dated: Urgent[] = forecast.events.flatMap((e) =>
      e.due && e.due.dueDate! <= soon ? [{ kind: e.direction, label: e.due.party, amount: e.due.amount, date: e.due.dueDate, late: e.overdue, projectId: null }] : [],
    );
    const collect = await this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const works = await worksByProject(tx);
      const names = new Map((await tx.project.findMany({ where: { currency } })).map((p) => [p.id, p.name]));
      const ours = (r: { projectId: string | null }) => !r.projectId || names.has(r.projectId);
      const near = { voidedAt: null, dueDate: { lte: fromDay(soon) } };
      // A bill already covered by a cheque or traite shows up as that cheque, not twice.
      const include = { payments: true, dues: { where: { voidedAt: null, settledOn: null } } };
      const add = (kind: 'PAY' | 'RECEIVE', label: string | null, r: { projectId: string | null; dueDate: Date | null; amount: Prisma.Decimal; payments: Parameters<typeof paidOf>[0]; dues: { amount: Prisma.Decimal }[] }) => {
        const left = r.amount.minus(paidOf(r.payments)).minus(sum(r.dues.map((d) => d.amount)));
        const date = toDay(r.dueDate)!;
        if (ours(r) && left.gt(0)) dated.push({ kind, label, amount: money(left), date, late: date < forecast.today, projectId: r.projectId });
      };
      if (actor.access.can('expenses.view')) for (const e of await tx.expense.findMany({ where: near, include })) add('PAY', e.payee, e);
      if (actor.access.can('invoices.view')) {
        // Contract work, when listed, already says what the client owes.
        for (const i of await tx.clientInvoice.findMany({ where: near, include })) if (!i.projectId || !works.has(i.projectId)) add('RECEIVE', i.party, i);
      }
      return [...works]
        .filter(([id, w]) => names.has(id) && w.toReceive.gt(0))
        .sort((a, b) => b[1].toReceive.comparedTo(a[1].toReceive))
        .map(([id, w]): Urgent => ({ kind: 'COLLECT', label: names.get(id)!, amount: money(w.toReceive), date: null, late: false, projectId: id }));
    });
    dated.sort((a, b) => a.date!.localeCompare(b.date!));
    return [
      ...(forecast.balance && forecast.shortfall ? [{ kind: 'SHORTFALL' as const, label: null, amount: forecast.shortfall.amount, date: forecast.shortfall.date, late: true, projectId: null }] : []),
      ...(wages.gt(0) ? [{ kind: 'WAGES' as const, label: null, amount: money(wages), date: null, late: true, projectId: null }] : []),
      ...dated.filter((d) => d.late), ...collect, ...dated.filter((d) => !d.late),
    ];
  }
}

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('dashboard/overview')
export class OverviewController {
  constructor(private readonly service: OverviewService) {}

  @RequirePermission('payments.view') @Get()
  overview(@CurrentActor() a: Actor, @Query() q: PeriodDto) { return this.service.overview(a, q); }
}
