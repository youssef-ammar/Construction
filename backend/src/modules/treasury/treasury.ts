import { PushService } from '../push/push';
import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { MoneyDue, Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { RequirePermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { badRequest, conflict, notFound } from '../../common/errors';
import { paidOf } from '../money/ledger';
import { companyToday } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { AMOUNT, VoidDto } from '../money/money';
import { INCLUDE, account } from '../payroll/payroll';
import { sum } from '../money/totals';
import { addMonths, wagePayouts } from './forecast';
import { postCharges } from '../money/recurring';

export class DueDto {
  @IsIn(['PAY', 'RECEIVE']) direction: 'PAY' | 'RECEIVE';
  @IsIn(['TRAITE', 'CHEQUE', 'OTHER']) kind: 'TRAITE' | 'CHEQUE' | 'OTHER';
  @IsString() @IsNotEmpty() @MaxLength(200) party: string;
  @Optional() @IsString() @MaxLength(100) number?: string;
  @Matches(AMOUNT) amount: string;
  /** Left out for an amount owed with no date yet. */
  @ValidateIf((_, v) => !!v) @IsDateString() dueDate?: string;
  @Optional() @IsString() @MaxLength(100) bank?: string;
  @Optional() @IsString() @MaxLength(500) note?: string;
  /** The same amount again each following month: a series of traites, or rent. */
  @Optional() @Type(() => Number) @IsInt() @Min(1) @Max(36) months?: number;
  /** The supplier bill this cheque or traite pays. */
  @Optional() @IsUUID() expenseId?: string;
  /** The client invoice it settles. */
  @Optional() @IsUUID() invoiceId?: string;
}
/** A correction of an entry still to be paid or received. */
export class DueChangeDto {
  @IsString() @IsNotEmpty() @MaxLength(200) party: string;
  @Matches(AMOUNT) amount: string;
  @ValidateIf((_, v) => !!v) @IsDateString() dueDate?: string;
  @Optional() @IsString() @MaxLength(100) bank?: string;
}
export class SettleDto { @IsDateString() date: string; }
export class BalanceDto { @Matches(/^-?\d{1,15}(\.\d{1,3})?$/) amount: string; }
export class ForecastDto { @Optional() @Type(() => Number) @IsIn([30, 60, 90]) days?: number; }

const money = (d: Prisma.Decimal) => d.toFixed(3);
const zero = new Prisma.Decimal(0);
const signed = (d: { direction: string; amount: Prisma.Decimal }) => (d.direction === 'PAY' ? d.amount.negated() : d.amount);
const present = (d: MoneyDue) => ({
  id: d.id, direction: d.direction, kind: d.kind, party: d.party, number: d.number, note: d.note,
  amount: money(d.amount), dueDate: toDay(d.dueDate), bank: d.bank, linked: !!(d.expenseId || d.invoiceId), settledOn: toDay(d.settledOn),
});

@Injectable()
export class TreasuryService {
  constructor(private readonly db: Database, private readonly push: PushService) {}

  /** What is in hand, what is coming, and the first day it is not enough. */
  forecast(actor: Actor, days = 30) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await postCharges(tx, actor.companyId);
      const today = await companyToday(tx, actor.companyId);
      const until = addDays(today, days);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const balance = await tx.cashBalance.findFirst({ orderBy: { createdAt: 'desc' } });
      const dues = await tx.moneyDue.findMany({ where: { voidedAt: null }, orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }] });

      // Every payment recorded since the figure was typed changes it, so it need not be typed again.
      let available = balance?.amount ?? zero;
      if (balance) {
        const moved = await tx.payment.findMany({ where: { voidedAt: null, createdAt: { gt: balance.createdAt }, date: { gte: balance.date } } });
        available = moved.reduce((total, p) => (p.direction === 'IN' ? total.plus(p.amount) : total.minus(p.amount)), available);
      }

      const payouts = new Map<string, { amount: Prisma.Decimal; workers: number; estimated: boolean }>();
      const recent = addDays(today, -28);
      for (const w of await tx.employee.findMany({ include: INCLUDE })) {
        const a = account(w, today);
        const earned = sum(w.rel_Attendance_employee.filter((d) => toDay(d.date)! > recent).map((d) => d.cost ?? zero));
        const worker = { frequency: a.frequency, payDay: a.payDay, owed: new Prisma.Decimal(a.owed), dueNow: new Prisma.Decimal(a.dueNow), perDay: a.active ? earned.dividedBy(28) : zero };
        for (const p of wagePayouts(worker, today, until)) {
          const line = payouts.get(p.date) ?? { amount: zero, workers: 0, estimated: false };
          payouts.set(p.date, { amount: line.amount.plus(p.amount), workers: line.workers + 1, estimated: line.estimated || p.estimated });
        }
      }

      // What has no date cannot be placed on a day; it only shows in the list of traites.
      const open = dues.filter((d) => !d.settledOn && d.dueDate);
      const events = [
        ...[...payouts].map(([date, w]) => ({
          date, type: 'WAGES' as const, direction: 'PAY' as const, value: w.amount.negated(),
          workers: w.workers, estimated: w.estimated, overdue: false, due: null,
        })),
        ...open.filter((d) => toDay(d.dueDate)! <= until).map((d) => ({
          // Something late still has to be paid, so it counts from today.
          date: toDay(d.dueDate)! < today ? today : toDay(d.dueDate)!, type: 'DUE' as const, direction: d.direction, value: signed(d),
          workers: 0, estimated: false, overdue: toDay(d.dueDate)! < today, due: present(d),
        })),
      // On the same day, money out is counted before money in.
      ].sort((a, b) => a.date.localeCompare(b.date) || a.value.comparedTo(b.value));

      let running = available;
      let lowest = available;
      let shortFrom: string | null = null;
      const lines = events.map(({ value, ...e }) => {
        running = running.plus(value);
        if (running.lt(lowest)) lowest = running;
        if (running.lt(0)) shortFrom ??= e.date;
        return { ...e, amount: money(value.abs()), balanceAfter: money(running) };
      });
      const total = (direction: 'PAY' | 'RECEIVE') => sum(events.filter((e) => e.direction === direction).map((e) => e.value.abs()));
      return {
        currency, today, until,
        balance: balance ? { entered: money(balance.amount), date: toDay(balance.date)! } : null,
        available: money(available),
        toPay: money(total('PAY')),
        wages: money(sum([...payouts.values()].map((w) => w.amount))),
        toReceive: money(total('RECEIVE')),
        after: money(running),
        shortfall: shortFrom ? { date: shortFrom, amount: money(lowest.negated()) } : null,
        events: lines,
        register: dues.filter((d) => d.direction === 'PAY').map(present),
        later: open.filter((d) => toDay(d.dueDate)! > until).map(present),
        done: dues.filter((d) => d.settledOn).sort((a, b) => b.settledAt!.getTime() - a.settledAt!.getTime()).slice(0, 20).map(present),
      };
    });
  }

  create(actor: Actor, { months = 1, ...dto }: DueDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const first = dto.dueDate?.slice(0, 10);
      if (!first && months !== 1) throw badRequest('INVALID_DATES', 'A repeated amount needs a date');
      if (dto.expenseId || dto.invoiceId) {
        if (dto.expenseId && dto.invoiceId) throw badRequest('INVALID_REFERENCE', 'A cheque or traite settles one thing');
        if (dto.direction !== (dto.expenseId ? 'PAY' : 'RECEIVE') || months !== 1) throw badRequest('INVALID_REFERENCE', 'This does not match what it settles');
        await this.mustOwe(tx, dto, dto.amount);
      }
      await tx.moneyDue.createMany({
        data: Array.from({ length: months }, (_, i) => ({
          companyId: actor.companyId, createdById: actor.id, direction: dto.direction, kind: dto.kind, party: dto.party,
          number: dto.number || null, note: dto.note || null, bank: dto.bank || null, amount: dto.amount, dueDate: first ? fromDay(addMonths(first, i)) : null,
          expenseId: dto.expenseId ?? null, invoiceId: dto.invoiceId ?? null,
        })),
      });
      await audit(tx, actor, client, { action: 'treasury.create', entityType: 'company', entityId: actor.companyId, after: { ...dto, months } });
    });
  }

  change(actor: Actor, id: string, dto: DueChangeDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const due = await tx.moneyDue.findFirst({ where: { id, voidedAt: null, settledOn: null } });
      if (!due) throw notFound();
      const amount = new Prisma.Decimal(dto.amount);
      if ((due.expenseId || due.invoiceId) && !amount.eq(due.amount)) await this.mustOwe(tx, due, amount);
      await tx.moneyDue.update({
        where: { id },
        data: { party: dto.party, amount, dueDate: dto.dueDate ? fromDay(dto.dueDate) : null, bank: dto.bank || null },
      });
      await audit(tx, actor, client, { action: 'treasury.update', entityType: 'company', entityId: actor.companyId, after: { dueId: id, ...dto } });
    });
  }

  /** Paid or received on `date`; `null` puts it back among what is still to come. */
  async settle(actor: Actor, id: string, date: string | null, client: Client) {
    const due = await this.db.tenant(actor.companyId, async (tx) => {
      const due = await tx.moneyDue.findFirst({ where: { id } });
      if (!due) throw notFound();
      const { count } = await tx.moneyDue.updateMany({
        where: { id, voidedAt: null, settledOn: date ? null : { not: null } },
        data: { settledOn: date ? fromDay(date) : null, settledAt: date ? new Date() : null },
      });
      if (!count) throw conflict('LOCKED', 'This entry was already changed');
      if (date) {
        const bill = due.expenseId || due.invoiceId ? await this.mustOwe(tx, due, due.amount) : null;
        await tx.payment.create({
          data: {
            companyId: actor.companyId, createdById: actor.id, dueId: id, direction: due.direction === 'PAY' ? 'OUT' : 'IN',
            method: due.kind, date: fromDay(date), amount: due.amount, party: due.party, reference: due.number, note: due.note,
            projectId: bill?.projectId ?? null, expenseId: due.expenseId, invoiceId: due.invoiceId,
          },
        });
      } else {
        await tx.payment.updateMany({ where: { dueId: id, voidedAt: null }, data: { voidedAt: new Date(), voidReason: 'Not paid after all' } });
      }
      await audit(tx, actor, client, { action: date ? 'treasury.settle' : 'treasury.reopen', entityType: 'company', entityId: actor.companyId, after: { dueId: id, date } });
      return due;
    });
    if (date) this.push.money(actor, { direction: due.direction === 'PAY' ? 'OUT' : 'IN', amount: due.amount.toFixed(3), party: due.party });
  }

  /** The bill or invoice, locked, provided this much is still owed on it. */
  private async mustOwe(tx: Tx, link: { expenseId?: string | null; invoiceId?: string | null }, amount: Prisma.Decimal | string) {
    const table = link.expenseId ? 'expenses' : 'client_invoices';
    const id = (link.expenseId ?? link.invoiceId)!;
    await tx.$queryRaw`SELECT 1 FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid FOR UPDATE`;
    const query = { where: { id, voidedAt: null }, include: { payments: true } };
    const row = link.expenseId ? await tx.expense.findFirst(query) : await tx.clientInvoice.findFirst(query);
    if (!row) throw conflict('LOCKED', 'This entry was cancelled');
    if (row.amount.minus(paidOf(row.payments)).lt(amount)) throw conflict('OVERPAID', 'The payment is more than what is still owed');
    return row;
  }

  cancel(actor: Actor, id: string, dto: VoidDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      if (!(await tx.moneyDue.count({ where: { id } }))) throw notFound();
      const { count } = await tx.moneyDue.updateMany({ where: { id, voidedAt: null, settledOn: null }, data: { voidedAt: new Date(), voidReason: dto.reason } });
      if (!count) throw conflict('LOCKED', 'This entry was already changed');
      await audit(tx, actor, client, { action: 'treasury.cancel', entityType: 'company', entityId: actor.companyId, after: { dueId: id, reason: dto.reason } });
    });
  }

  setBalance(actor: Actor, dto: BalanceDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const date = fromDay(await companyToday(tx, actor.companyId));
      await tx.cashBalance.create({ data: { companyId: actor.companyId, createdById: actor.id, date, amount: dto.amount } });
      await audit(tx, actor, client, { action: 'treasury.balance', entityType: 'company', entityId: actor.companyId, after: { amount: dto.amount } });
    });
  }
}

@ApiTags('treasury')
@ApiBearerAuth()
@Controller('treasury')
export class TreasuryController {
  constructor(private readonly treasury: TreasuryService) {}

  @RequirePermission('payments.view') @Get()
  forecast(@CurrentActor() a: Actor, @Query() q: ForecastDto) { return this.treasury.forecast(a, q.days); }

  @RequirePermission('payments.create') @Post('dues') @HttpCode(204)
  async create(@CurrentActor() a: Actor, @Body() dto: DueDto, @ClientInfo() c: Client) { await this.treasury.create(a, dto, c); }

  @RequirePermission('payments.create') @Patch('dues/:id') @HttpCode(204)
  async change(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DueChangeDto, @ClientInfo() c: Client) {
    await this.treasury.change(a, id, dto, c);
  }

  @RequirePermission('payments.create') @Post('dues/:id/settle') @HttpCode(204)
  async settle(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SettleDto, @ClientInfo() c: Client) {
    await this.treasury.settle(a, id, dto.date, c);
  }

  @RequirePermission('payments.create') @Post('dues/:id/reopen') @HttpCode(204)
  async reopen(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { await this.treasury.settle(a, id, null, c); }

  @RequirePermission('payments.create') @Post('dues/:id/cancel') @HttpCode(204)
  async cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    await this.treasury.cancel(a, id, dto, c);
  }

  @RequirePermission('payments.create') @Put('balance') @HttpCode(204)
  async balance(@CurrentActor() a: Actor, @Body() dto: BalanceDto, @ClientInfo() c: Client) { await this.treasury.setBalance(a, dto, c); }
}
