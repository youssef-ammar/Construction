import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PaymentMethod, Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsNotEmpty, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';
import { ProjectPermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { companyToday, fullName, writableProject } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { paidOf } from '../money/ledger';
import { AMOUNT, VoidDto } from '../money/money';
import { sum } from '../money/totals';
import { Cases, addCases, casesOf } from './cases';

const STATUSES = ['executedPaid', 'executedUnpaid', 'notExecuted', 'advance'] as const;
const METHODS = Object.values(PaymentMethod);
const present = (_: unknown, value: unknown) => value !== null && value !== '' && value !== undefined;

export class WorkDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) name: string;
  @IsDateString() date: string;
  /** Left out for a fixed price. */
  @ValidateIf(present) @Matches(AMOUNT) quantity?: string | null;
  @Optional() @Transform(trim) @IsString() @MaxLength(20) unit?: string;
  /** Of one unit, or of the whole work when there is no quantity. */
  @Matches(AMOUNT) price: string;
  @Optional() @IsString() @MaxLength(1000) note?: string;
}
export class NewWorkDto extends WorkDto {
  /** Agreed outside the first contract. */
  @IsBoolean() supplement: boolean;
}
export class ProgressDto {
  /** The quantity done so far, or a percentage when the price is fixed. */
  @Matches(/^\d{1,15}(\.\d{1,3})?$/) executed: string;
}

/** One status for the whole of a piece of work, chosen by hand. */
export class StatusDto {
  @IsIn(STATUSES) status: (typeof STATUSES)[number];
  /** Of the payment of what is still owed, when the status says it is paid. */
  @IsDateString() date: string;
  @ValidateIf(present) @IsIn(METHODS) method?: PaymentMethod;
}

const INCLUDE = { payments: true, createdBy: true } satisfies Prisma.WorkItemInclude;
type WorkRow = Prisma.WorkItemGetPayload<{ include: typeof INCLUDE }>;

const money = (d: Prisma.Decimal) => d.toFixed(3);
const split = (c: Cases) => ({
  total: money(c.total), executedPaid: money(c.executedPaid), executedUnpaid: money(c.executedUnpaid), notExecuted: money(c.notExecuted), advance: money(c.advance),
});
const view = (w: WorkRow) => ({
  id: w.id, supplement: w.supplement, name: w.name, date: toDay(w.date)!, quantity: w.quantity?.toString() ?? null, unit: w.unit, price: money(w.price),
  executed: w.executed.toString(), percent: w.executed.times(100).dividedBy(w.quantity ?? 100).toDecimalPlaces(1).toNumber(),
  note: w.note, by: fullName(w.createdBy), voided: !!w.voidedAt, voidReason: w.voidReason,
  outstanding: money(w.amount.minus(paidOf(w.payments))), ...split(casesOf(w, paidOf(w.payments))),
});

@Injectable()
export class WorksService {
  constructor(private readonly db: Database) {}

  list(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } });
      const rows = await tx.workItem.findMany({ where: { projectId }, include: INCLUDE, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] });
      const live = rows.filter((w) => !w.voidedAt);
      const totals = (works: WorkRow[]) => split(addCases(works.map((w) => casesOf(w, paidOf(w.payments)))));
      const loose = await tx.payment.findMany({ where: { projectId, direction: 'IN', workItemId: null, voidedAt: null } });
      return {
        currency: project.currency, contractValue: money(project.contractValue),
        contract: totals(live.filter((w) => !w.supplement)), supplements: totals(live.filter((w) => w.supplement)), all: totals(live),
        /** Received for the project without saying for which work. */
        unassigned: money(sum(loose.map((p) => p.amount))),
        items: rows.map(view),
      };
    });
  }

  create(actor: Actor, projectId: string, { supplement, ...dto }: NewWorkDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      const row = await tx.workItem.create({ data: { ...this.data(dto), supplement, companyId: actor.companyId, projectId, createdById: actor.id } });
      await audit(tx, actor, client, { action: 'works.create', entityType: 'work_item', entityId: row.id, after: { supplement, ...dto } });
      return { id: row.id };
    });
  }

  update(actor: Actor, projectId: string, id: string, dto: WorkDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = await this.live(tx, projectId, id);
      const data = this.data(dto);
      if (data.amount.lt(paidOf(before.payments))) throw conflict('BELOW_PAID', 'The amount is less than what was already paid');
      // 60 is a percentage without a quantity and 60 units with one: what is done must be entered again.
      const measure = !!data.quantity === !!before.quantity;
      if (measure && before.executed.gt(data.quantity ?? 100)) throw conflict('BELOW_EXECUTED', 'The quantity is less than what is already done');
      await tx.workItem.update({ where: { id }, data: { ...data, ...(!measure && { executed: 0 }) } });
      await audit(tx, actor, client, { action: 'works.update', entityType: 'work_item', entityId: id, before: view(before), after: dto });
      return { id };
    });
  }

  async progress(actor: Actor, projectId: string, id: string, dto: ProgressDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const work = await this.live(tx, projectId, id);
      if (new Prisma.Decimal(dto.executed).gt(work.quantity ?? 100)) throw badRequest('OVER_EXECUTED', 'This is more than the work ordered');
      await tx.workItem.update({ where: { id }, data: { executed: dto.executed } });
      await audit(tx, actor, client, { action: 'works.progress', entityType: 'work_item', entityId: id, before: { executed: work.executed }, after: dto });
    });
  }

  /** Sets what is done to all or nothing, and records what is still owed as received when the status says paid. */
  async status(actor: Actor, projectId: string, id: string, dto: StatusDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const work = await this.live(tx, projectId, id);
      const done = dto.status === 'executedPaid' || dto.status === 'executedUnpaid';
      const paid = dto.status === 'executedPaid' || dto.status === 'advance';
      // Money received stays received: its payments are cancelled first, deliberately.
      if (!paid && work.payments.some((p) => !p.voidedAt)) throw conflict('HAS_PAYMENTS', 'Cancel the payments of this work first');
      const owed = work.amount.minus(paidOf(work.payments));
      if (paid && owed.gt(0)) {
        if (!actor.access.can('payments.create', projectId)) throw forbidden();
        if (dto.date.slice(0, 10) > addDays(await companyToday(tx, actor.companyId), 1)) throw badRequest('FUTURE_DATE', 'The date is in the future');
        const payment = await tx.payment.create({
          data: {
            companyId: actor.companyId, projectId, workItemId: id, createdById: actor.id,
            direction: 'IN', category: 'CLIENT', date: fromDay(dto.date), amount: owed, method: dto.method || null,
          },
        });
        await audit(tx, actor, client, { action: 'payments.create', entityType: 'payment', entityId: payment.id, after: { workItemId: id, amount: money(owed), date: dto.date } });
      }
      const executed = done ? work.quantity ?? new Prisma.Decimal(100) : new Prisma.Decimal(0);
      await tx.workItem.update({ where: { id }, data: { executed } });
      await audit(tx, actor, client, { action: 'works.status', entityType: 'work_item', entityId: id, before: { executed: work.executed }, after: { status: dto.status, executed } });
    });
  }

  async cancel(actor: Actor, projectId: string, id: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      // Money received stays received: its payments are cancelled first, deliberately.
      if ((await this.live(tx, projectId, id)).payments.some((p) => !p.voidedAt)) throw conflict('HAS_PAYMENTS', 'Cancel the payments of this work first');
      await tx.workItem.update({ where: { id }, data: { voidedAt: new Date(), voidReason: dto.reason } });
      await audit(tx, actor, client, { action: 'works.cancel', entityType: 'work_item', entityId: id, after: { reason: dto.reason } });
    });
  }

  private data(dto: WorkDto) {
    const quantity = dto.quantity ? new Prisma.Decimal(dto.quantity) : null;
    const price = new Prisma.Decimal(dto.price);
    const amount = price.times(quantity ?? 1).toDecimalPlaces(3);
    if (amount.lte(0) || amount.gte('1e15')) throw badRequest('INVALID_AMOUNT', 'Check the quantity and the price');
    return { name: dto.name, date: fromDay(dto.date), quantity, unit: (quantity && dto.unit) || null, price, amount, note: dto.note || null };
  }

  /** The work, held so a payment entered at the same moment cannot slip past a check. */
  private async live(tx: Tx, projectId: string, id: string): Promise<WorkRow> {
    await writableProject(tx, projectId);
    await tx.$queryRaw`SELECT 1 FROM work_items WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.workItem.findFirst({ where: { id, projectId }, include: INCLUDE });
    if (!row) throw notFound();
    if (row.voidedAt) throw conflict('LOCKED', 'This entry was cancelled');
    return row;
  }
}

@ApiTags('works')
@ApiBearerAuth()
@Controller('projects/:id/works')
export class WorksController {
  constructor(private readonly works: WorksService) {}

  @ProjectPermission('projects.view_financials') @Get()
  list(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.works.list(a, p); }

  @ProjectPermission('invoices.create') @Post()
  create(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: NewWorkDto, @ClientInfo() c: Client) {
    return this.works.create(a, p, dto, c);
  }

  @ProjectPermission('invoices.update') @Patch(':workId')
  update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('workId', ParseUUIDPipe) w: string, @Body() dto: WorkDto, @ClientInfo() c: Client) {
    return this.works.update(a, p, w, dto, c);
  }

  @ProjectPermission('invoices.update') @Post(':workId/progress') @HttpCode(204)
  progress(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('workId', ParseUUIDPipe) w: string, @Body() dto: ProgressDto, @ClientInfo() c: Client) {
    return this.works.progress(a, p, w, dto, c);
  }

  @ProjectPermission('invoices.update') @Post(':workId/status') @HttpCode(204)
  status(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('workId', ParseUUIDPipe) w: string, @Body() dto: StatusDto, @ClientInfo() c: Client) {
    return this.works.status(a, p, w, dto, c);
  }

  @ProjectPermission('invoices.delete') @Post(':workId/cancel') @HttpCode(204)
  cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('workId', ParseUUIDPipe) w: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.works.cancel(a, p, w, dto, c);
  }
}
