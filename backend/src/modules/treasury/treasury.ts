import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { MoneyDue, Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { RequirePermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { conflict, notFound } from '../../common/errors';
import { companyToday } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { AMOUNT, VoidDto } from '../money/money';
import { INCLUDE, account } from '../payroll/payroll';
import { sum } from '../money/totals';
import { addMonths, wagePayouts } from './forecast';

export class DueDto {
  @IsIn(['PAY', 'RECEIVE']) direction: 'PAY' | 'RECEIVE';
  @IsIn(['TRAITE', 'CHEQUE', 'OTHER']) kind: 'TRAITE' | 'CHEQUE' | 'OTHER';
  @IsString() @IsNotEmpty() @MaxLength(200) party: string;
  @Optional() @IsString() @MaxLength(100) number?: string;
  @Matches(AMOUNT) amount: string;
  @IsDateString() dueDate: string;
  @Optional() @IsString() @MaxLength(500) note?: string;
  /** The same amount again each following month: a series of traites, or rent. */
  @Optional() @Type(() => Number) @IsInt() @Min(1) @Max(36) months?: number;
}
export class SettleDto { @IsDateString() date: string; }
export class BalanceDto { @Matches(/^-?\d{1,15}(\.\d{1,3})?$/) amount: string; }
export class ForecastDto { @Optional() @Type(() => Number) @IsIn([30, 60, 90]) days?: number; }

const money = (d: Prisma.Decimal) => d.toFixed(3);
const zero = new Prisma.Decimal(0);
const signed = (d: { direction: string; amount: Prisma.Decimal }) => (d.direction === 'PAY' ? d.amount.negated() : d.amount);
const present = (d: MoneyDue) => ({
  id: d.id, direction: d.direction, kind: d.kind, party: d.party, number: d.number, note: d.note,
  amount: money(d.amount), dueDate: toDay(d.dueDate)!, settledOn: toDay(d.settledOn),
});

@Injectable()
export class TreasuryService {
  constructor(private readonly db: Database) {}

  /** What is in hand, what is coming, and the first day it is not enough. */
  forecast(actor: Actor, days = 30) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const today = await companyToday(tx, actor.companyId);
      const until = addDays(today, days);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const balance = await tx.cashBalance.findFirst({ orderBy: { createdAt: 'desc' } });
      const dues = await tx.moneyDue.findMany({ where: { voidedAt: null }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] });

      // Money recorded as moved since the figure was typed changes it, so it need not be typed again.
      let available = balance?.amount ?? zero;
      if (balance) {
        for (const d of dues) if (d.settledAt && d.settledAt > balance.createdAt && d.settledOn! >= balance.date) available = available.plus(signed(d));
        const wages = await tx.wagePayment.findMany({ where: { voidedAt: null, createdAt: { gt: balance.createdAt }, date: { gte: balance.date } } });
        available = available.minus(sum(wages.map((w) => w.amount)));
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

      const open = dues.filter((d) => !d.settledOn);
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
        later: open.filter((d) => toDay(d.dueDate)! > until).map(present),
        done: dues.filter((d) => d.settledOn).sort((a, b) => b.settledAt!.getTime() - a.settledAt!.getTime()).slice(0, 20).map(present),
      };
    });
  }

  create(actor: Actor, { months = 1, ...dto }: DueDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const first = dto.dueDate.slice(0, 10);
      await tx.moneyDue.createMany({
        data: Array.from({ length: months }, (_, i) => ({
          companyId: actor.companyId, createdById: actor.id, direction: dto.direction, kind: dto.kind, party: dto.party,
          number: dto.number || null, note: dto.note || null, amount: dto.amount, dueDate: fromDay(addMonths(first, i)),
        })),
      });
      await audit(tx, actor, client, { action: 'treasury.create', entityType: 'company', entityId: actor.companyId, after: { ...dto, months } });
    });
  }

  /** Paid or received on `date`; `null` puts it back among what is still to come. */
  settle(actor: Actor, id: string, date: string | null, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      if (!(await tx.moneyDue.count({ where: { id } }))) throw notFound();
      const { count } = await tx.moneyDue.updateMany({
        where: { id, voidedAt: null, settledOn: date ? null : { not: null } },
        data: { settledOn: date ? fromDay(date) : null, settledAt: date ? new Date() : null },
      });
      if (!count) throw conflict('LOCKED', 'This entry was already changed');
      await audit(tx, actor, client, { action: date ? 'treasury.settle' : 'treasury.reopen', entityType: 'company', entityId: actor.companyId, after: { dueId: id, date } });
    });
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
