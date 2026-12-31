import { PushService } from '../push/push';
import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma, PaymentMethod } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { Authenticated, RequirePermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { companyToday, fullName } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { priceAttendance } from '../hr/costing';
import { STANDARD_DAY_HOURS } from '../hr/pay';
import { AMOUNT, VoidDto } from '../money/money';
import { sum } from '../money/totals';
import { Frequency, paydays } from './schedule';

const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;

export class WagePaymentDto {
  @Optional() @IsIn(['CASH', 'TRANSFER', 'CHEQUE', 'TRAITE', 'CARD', 'OTHER']) method?: PaymentMethod;
  @IsDateString() date: string;
  @Matches(AMOUNT) amount: string;
  @Optional() @IsString() @MaxLength(500) note?: string;
}
export class ScheduleDto {
  @IsIn(FREQUENCIES) frequency: Frequency;
  @Type(() => Number) @IsInt() @Min(1) @Max(28) payDay: number;
}
export class RateDto {
  /** One of the two: a day is eight hours. */
  @ValidateIf((o: RateDto) => o.hourlyRate === undefined) @Matches(AMOUNT) dailyRate?: string;
  @Optional() @Matches(AMOUNT) hourlyRate?: string;
  @IsDateString() effectiveFrom: string;
  @Optional() @IsUUID() projectId?: string;
}

export const INCLUDE = {
  compensations: true,
  bonuses: { where: { voidedAt: null } },
  rates: { orderBy: { effectiveFrom: 'asc' } },
  assignments: { include: { project: true } },
  payments: { include: { createdBy: true }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }] },
  rel_Attendance_employee: { where: { hours: { gt: 0 } }, include: { project: true }, orderBy: { date: 'desc' } },
} satisfies Prisma.EmployeeInclude;
type Worker = Prisma.EmployeeGetPayload<{ include: typeof INCLUDE }>;

const money = (d: Prisma.Decimal) => d.toFixed(3);
const zero = new Prisma.Decimal(0);

const hourly = (daily: Prisma.Decimal | string) => money(new Prisma.Decimal(daily).dividedBy(STANDARD_DAY_HOURS));

/** The agreed daily rate on a day: for one project, or the usual one when `projectId` is null. */
const rateOn = (worker: Worker, projectId: string | null, day: string) =>
  [...worker.rates].reverse().find((r) => r.projectId === projectId && toDay(r.effectiveFrom)! <= day)?.dailyRate;

/** Where one worker stands today. Earned comes from priced attendance; paid from wage payments. */
export function account(worker: Worker, today: string) {
  const days = worker.rel_Attendance_employee;
  const bonus = (until: string) => sum(worker.bonuses.filter((b) => toDay(b.date)! <= until).map((b) => b.amount));
  const earned = sum(days.map((d) => d.cost ?? zero)).plus(bonus('9999-12-31'));
  const payments = worker.payments.filter((p) => !p.voidedAt);
  const paid = sum(payments.map((p) => p.amount));
  const owed = earned.minus(paid);
  const { last, next } = paydays(worker.payFrequency, worker.payDay, today);
  const due = Prisma.Decimal.max(zero, sum(days.filter((d) => toDay(d.date)! <= last).map((d) => d.cost ?? zero)).plus(bonus(last)).minus(paid));
  const countSince = (from: string) => new Set(days.filter((d) => toDay(d.date)! >= from).map((d) => toDay(d.date))).size;
  const agreed = rateOn(worker, null, today);
  const pay = worker.compensations[0];
  const current = agreed ?? (pay?.dailyRate.gt(0) ? pay.dailyRate : (pay?.hourlyRate.times(STANDARD_DAY_HOURS) ?? zero));
  const month = days.filter((d) => toDay(d.date)!.startsWith(today.slice(0, 7)));
  return {
    id: worker.id, reference: worker.reference, name: fullName(worker), position: worker.position, active: worker.status !== 'TERMINATED',
    frequency: worker.payFrequency as Frequency, payDay: worker.payDay, dailyRate: money(current), hourlyRate: hourly(current),
    hoursThisMonth: sum(month.map((d) => d.hours)).toNumber(), hoursTotal: sum(days.map((d) => d.hours)).toNumber(),
    projectRates: new Set(worker.rates.filter((r) => r.projectId).map((r) => r.projectId)).size,
    daysThisWeek: countSince(addDays(today, -((fromDay(today).getUTCDay() + 6) % 7))),
    daysThisMonth: countSince(`${today.slice(0, 7)}-01`),
    daysTotal: countSince('0000-01-01'),
    earned: money(earned), paid: money(paid), owed: money(owed), dueNow: money(due),
    nextPayday: next,
    state: due.gt(0) ? 'DUE' : owed.gt(0) ? 'UPCOMING' : owed.lt(0) ? 'ADVANCE' : 'SETTLED',
    unpricedDays: days.filter((d) => d.cost === null).length,
    lastPaid: payments[0] ? { date: toDay(payments[0].date)!, amount: money(payments[0].amount) } : null,
  };
}

@Injectable()
export class PayrollService {
  constructor(private readonly db: Database, private readonly push: PushService) {}

  overview(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const today = await companyToday(tx, actor.companyId);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const rows = await tx.employee.findMany({ include: INCLUDE, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] });
      // Someone who left stays listed only while money is still open between you.
      const workers = rows.map((w) => account(w, today)).filter((w) => w.active || Number(w.owed) !== 0);
      const total = (values: string[]) => money(sum(values.map((v) => new Prisma.Decimal(v))));
      const month = today.slice(0, 7);
      return {
        currency, today,
        totals: {
          dueNow: total(workers.map((w) => w.dueNow)),
          owed: total(workers.filter((w) => Number(w.owed) > 0).map((w) => w.owed)),
          paidThisMonth: money(sum(rows.flatMap((r) => r.payments.filter((p) => !p.voidedAt && toDay(p.date)!.startsWith(month)).map((p) => p.amount)))),
          earnedThisMonth: money(sum(rows.flatMap((r) => r.rel_Attendance_employee.filter((d) => toDay(d.date)!.startsWith(month)).map((d) => d.cost ?? zero)))),
        },
        workers,
      };
    });
  }

  detail(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const today = await companyToday(tx, actor.companyId);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const worker = await this.worker(tx, id);
      const days = worker.rel_Attendance_employee;
      const group = (key: (d: Worker['rel_Attendance_employee'][number]) => string) => {
        const groups = new Map<string, Worker['rel_Attendance_employee']>();
        for (const d of days) groups.set(key(d), [...(groups.get(key(d)) ?? []), d]);
        return [...groups].map(([k, list]) => ({
          key: k, days: new Set(list.map((d) => toDay(d.date))).size, from: toDay(list.at(-1)!.date)!, to: toDay(list[0]!.date)!,
          hours: sum(list.map((d) => d.hours)).toNumber(),
          overtime: list.reduce((n, d) => n + d.overtimeHours.toNumber(), 0), earned: money(sum(list.map((d) => d.cost ?? zero))),
        }));
      };
      const usual = account(worker, today).dailyRate;
      // Every project the worker is on, or has worked on, with what a day is worth there.
      const projects = new Map([...worker.assignments.map((a) => a.project), ...days.map((d) => d.project)].map((p) => [p.id, p.name]));
      const daily = (rate: Prisma.Decimal | null) => (rate ? money(rate.times(STANDARD_DAY_HOURS)) : '');
      return {
        currency, today, ...account(worker, today),
        // "3 months at 50, then 60": days and money at each daily rate.
        byRate: group((d) => `${d.project.name}|${daily(d.costRate)}`)
          .map(({ key, ...g }) => {
            const dailyRate = key.slice(key.lastIndexOf('|') + 1) || null;
            return { project: key.slice(0, key.lastIndexOf('|')), dailyRate, hourlyRate: dailyRate && hourly(dailyRate), ...g };
          })
          .sort((a, b) => a.project.localeCompare(b.project) || a.from.localeCompare(b.from)),
        projects: [...projects].sort((a, b) => a[1].localeCompare(b[1])).map(([projectId, name]) => {
          const own = rateOn(worker, projectId, today);
          const worked = days.filter((d) => d.projectId === projectId);
          return {
            id: projectId, name, ownRate: worker.rates.some((r) => r.projectId === projectId), dailyRate: own ? money(own) : usual, hourlyRate: hourly(own ?? usual),
            hours: sum(worked.map((d) => d.hours)).toNumber(),
            days: new Set(worked.map((d) => toDay(d.date))).size, earned: money(sum(worked.map((d) => d.cost ?? zero))),
          };
        }),
        byMonth: group((d) => toDay(d.date)!.slice(0, 7)).map(({ key, ...g }) => ({ month: key, ...g })),
        days: days.slice(0, 62).map((d) => ({
          date: toDay(d.date)!, project: d.project.name, hours: d.hours.toNumber(), overtime: d.overtimeHours.toNumber(),
          amount: d.cost === null ? null : money(d.cost),
        })),
        rates: worker.rates.map((r) => ({ projectId: r.projectId, dailyRate: money(r.dailyRate), from: toDay(r.effectiveFrom)! })),
        payments: worker.payments.map((p) => ({
          id: p.id, date: toDay(p.date)!, amount: money(p.amount), note: p.note, by: fullName(p.createdBy), voided: !!p.voidedAt, voidReason: p.voidReason,
        })),
      };
    });
  }

  async pay(actor: Actor, id: string, dto: WagePaymentDto, client: Client) {
    const saved = await this.db.tenant(actor.companyId, async (tx) => {
      await this.notSelf(tx, actor, id);
      if (dto.date.slice(0, 10) > addDays(await companyToday(tx, actor.companyId), 1)) throw badRequest('FUTURE_DATE', 'The date is in the future');
      const row = await tx.payment.create({
        data: { companyId: actor.companyId, employeeId: id, createdById: actor.id, direction: 'OUT', date: fromDay(dto.date), amount: dto.amount, note: dto.note || null, method: dto.method || null },
      });
      // Amounts stay out of the audit log, which more people can read than salaries.
      await audit(tx, actor, client, { action: 'payroll.pay', entityType: 'employee', entityId: id, after: { paymentId: row.id } });
      const worker = await tx.employee.findUniqueOrThrow({ where: { id } });
      return { id: row.id, worker: fullName(worker) };
    });
    this.push.money(actor, { direction: 'OUT', amount: dto.amount, party: saved.worker });
    return { id: saved.id };
  }

  async cancel(actor: Actor, id: string, paymentId: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await this.notSelf(tx, actor, id);
      if (!(await tx.payment.count({ where: { id: paymentId, employeeId: id } }))) throw notFound();
      const { count } = await tx.payment.updateMany({ where: { id: paymentId, voidedAt: null }, data: { voidedAt: new Date(), voidReason: dto.reason } });
      if (!count) throw conflict('LOCKED', 'This entry was cancelled');
      await audit(tx, actor, client, { action: 'payroll.cancel_payment', entityType: 'employee', entityId: id, after: { paymentId, reason: dto.reason } });
    });
  }

  async schedule(actor: Actor, id: string, dto: ScheduleDto, client: Client): Promise<void> {
    if (dto.frequency === 'WEEKLY' && dto.payDay > 7) throw badRequest('INVALID_PAY_DAY', 'Choose a day of the week');
    await this.db.tenant(actor.companyId, async (tx) => {
      await this.notSelf(tx, actor, id);
      await tx.employee.update({ where: { id }, data: { payFrequency: dto.frequency, payDay: dto.payDay } });
      await audit(tx, actor, client, { action: 'payroll.schedule', entityType: 'employee', entityId: id, after: dto });
    });
  }

  async rate(actor: Actor, id: string, dto: RateDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await this.notSelf(tx, actor, id);
      const worker = await this.worker(tx, id);
      const today = await companyToday(tx, actor.companyId);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const from = fromDay(dto.effectiveFrom);
      const projectId = dto.projectId || null;
      if (projectId && !worker.assignments.some((a) => a.projectId === projectId) && !worker.rel_Attendance_employee.some((d) => d.projectId === projectId)) {
        throw badRequest('NOT_ON_PROJECT', 'The worker is not on this project');
      }
      const save = async (effectiveFrom: Date, dailyRate: Prisma.Decimal | string) => {
        const { count } = await tx.employeeRate.updateMany({ where: { employeeId: id, projectId, effectiveFrom }, data: { dailyRate } });
        if (!count) await tx.employeeRate.create({ data: { companyId: actor.companyId, employeeId: id, projectId, effectiveFrom, dailyRate } });
      };
      // The first change of the usual rate keeps the old one on record for the time before it.
      const old = worker.compensations[0]?.dailyRate;
      if (!projectId && !worker.rates.some((r) => !r.projectId) && old?.gt(0)) {
        const first = worker.employmentDate ?? worker.rel_Attendance_employee.at(-1)?.date;
        if (first && first < from) await save(first, old);
      }
      await save(from, dto.hourlyRate ? new Prisma.Decimal(dto.hourlyRate).times(STANDARD_DAY_HOURS) : dto.dailyRate!);
      // Days from that date on are priced again, so a rate entered late still counts.
      await this.reprice(tx, { employeeId: id, date: { gte: from }, ...(projectId && { projectId }) });
      const latest = await tx.employeeRate.findFirst({ where: { employeeId: id, projectId: null, effectiveFrom: { lte: fromDay(today) } }, orderBy: { effectiveFrom: 'desc' } });
      if (latest) {
        await tx.employeeCompensation.upsert({
          where: { employeeId: id },
          create: { companyId: actor.companyId, employeeId: id, currency, dailyRate: latest.dailyRate },
          update: { dailyRate: latest.dailyRate },
        });
      }
      await audit(tx, actor, client, { action: 'payroll.set_rate', entityType: 'employee', entityId: id, after: { effectiveFrom: dto.effectiveFrom, projectId } });
    });
  }

  /** Drops a project's own rate: the days worked there are counted at the usual rate again. */
  async removeProjectRate(actor: Actor, id: string, projectId: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await this.notSelf(tx, actor, id);
      const { count } = await tx.employeeRate.deleteMany({ where: { employeeId: id, projectId } });
      if (!count) throw notFound();
      await this.reprice(tx, { employeeId: id, projectId });
      await audit(tx, actor, client, { action: 'payroll.remove_project_rate', entityType: 'employee', entityId: id, after: { projectId } });
    });
  }

  private async reprice(tx: Tx, where: Prisma.AttendanceWhereInput & { employeeId: string }): Promise<void> {
    await tx.attendance.updateMany({ where, data: { costRate: null, cost: null } });
    await priceAttendance(tx, { employeeId: where.employeeId, cost: null });
  }

  /** What was bought as materials, across the projects whose money the caller may see. */
  materials(actor: Actor) {
    const expenses = actor.access.projectScope('expenses.view');
    const financials = actor.access.projectScope('projects.view_financials');
    if ((!expenses.all && !expenses.ids.length) || (!financials.all && !financials.ids.length)) throw forbidden();
    return this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const projects = (await tx.project.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' } })).filter(
        (p) => p.currency === currency && actor.access.can('expenses.view', p.id) && actor.access.can('projects.view_financials', p.id),
      );
      const rows = await tx.expense.findMany({
        where: { projectId: { in: projects.map((p) => p.id) }, category: 'MATERIALS', voidedAt: null }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      });
      const month = (await companyToday(tx, actor.companyId)).slice(0, 7);
      const name = new Map(projects.map((p) => [p.id, p.name]));
      const totals = (key: (r: (typeof rows)[number]) => string) => {
        const map = new Map<string, Prisma.Decimal>();
        for (const r of rows) map.set(key(r), (map.get(key(r)) ?? zero).plus(r.amount));
        return [...map].sort((a, b) => b[1].comparedTo(a[1]));
      };
      return {
        currency,
        total: money(sum(rows.map((r) => r.amount))),
        thisMonth: money(sum(rows.filter((r) => toDay(r.date)!.startsWith(month)).map((r) => r.amount))),
        byProject: totals((r) => r.projectId!).map(([id, total]) => ({ id, name: name.get(id)!, total: money(total) })),
        bySupplier: totals((r) => r.payee ?? '').map(([supplier, total]) => ({ supplier: supplier || null, total: money(total) })),
        items: rows.slice(0, 100).map((r) => ({ id: r.id, date: toDay(r.date)!, project: name.get(r.projectId!)!, projectId: r.projectId!, supplier: r.payee, note: r.note, amount: money(r.amount) })),
        projects: projects.filter((p) => actor.access.can('expenses.create', p.id)).map((p) => ({ id: p.id, name: p.name })),
      };
    });
  }

  private async worker(tx: Tx, id: string): Promise<Worker> {
    const worker = await tx.employee.findUnique({ where: { id }, include: INCLUDE });
    if (!worker) throw notFound();
    return worker;
  }

  /** Nobody records their own pay. */
  private async notSelf(tx: Tx, actor: Actor, id: string): Promise<void> {
    const employee = await tx.employee.findUnique({ where: { id } });
    if (!employee) throw notFound();
    if (employee.userId === actor.id) throw forbidden('SELF_CHANGE', 'You cannot change your own pay');
  }
}

@ApiTags('payroll')
@ApiBearerAuth()
@Controller()
export class PayrollController {
  constructor(private readonly payroll: PayrollService) {}

  @RequirePermission('employees.manage_salary') @Get('payroll')
  overview(@CurrentActor() a: Actor) { return this.payroll.overview(a); }

  @RequirePermission('employees.manage_salary') @Get('payroll/:employeeId')
  detail(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string) { return this.payroll.detail(a, id); }

  @RequirePermission('employees.manage_salary') @Post('payroll/:employeeId/payments')
  pay(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Body() dto: WagePaymentDto, @ClientInfo() c: Client) {
    return this.payroll.pay(a, id, dto, c);
  }

  @RequirePermission('employees.manage_salary') @Post('payroll/:employeeId/payments/:paymentId/cancel') @HttpCode(204)
  cancel(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Param('paymentId', ParseUUIDPipe) p: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.payroll.cancel(a, id, p, dto, c);
  }

  @RequirePermission('employees.manage_salary') @Put('payroll/:employeeId/schedule') @HttpCode(204)
  schedule(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Body() dto: ScheduleDto, @ClientInfo() c: Client) {
    return this.payroll.schedule(a, id, dto, c);
  }

  @RequirePermission('employees.manage_salary') @Post('payroll/:employeeId/rates') @HttpCode(204)
  rate(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Body() dto: RateDto, @ClientInfo() c: Client) {
    return this.payroll.rate(a, id, dto, c);
  }

  @RequirePermission('employees.manage_salary') @Delete('payroll/:employeeId/rates/:projectId') @HttpCode(204)
  removeRate(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Param('projectId', ParseUUIDPipe) p: string, @ClientInfo() c: Client) {
    return this.payroll.removeProjectRate(a, id, p, c);
  }

  /** Signed-in is enough to call; the query is limited to what the caller may see, else 403. */
  @Authenticated() @Get('material-costs')
  materials(@CurrentActor() a: Actor) { return this.payroll.materials(a); }
}
