import {
  Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ExpenseCategory, Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsString, IsUUID, Length, Matches, MaxLength, ValidateIf } from 'class-validator';
import { ProjectPermission } from '../../access/decorators';
import { Attachments, fileUpload, presentFile } from '../../common/attachments';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { badRequest, conflict, notFound } from '../../common/errors';
import { companyToday, fullName, writableProject } from '../../common/lookups';
import { PageQuery, paging } from '../../common/pagination';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import type { Upload } from '../../common/storage';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { spending, sum, totalsBy } from './totals';

const CATEGORIES = Object.values(ExpenseCategory);
/** TND has three decimals. Zero is not an entry. */
export const AMOUNT = /^(?!0+(\.0+)?$)\d{1,15}(\.\d{1,3})?$/;
const present = (_: unknown, value: unknown) => value !== null && value !== '' && value !== undefined;

export class ExpenseDto {
  @IsDateString() date: string;
  @Matches(AMOUNT) amount: string;
  @IsIn(CATEGORIES) category: ExpenseCategory;
  @ValidateIf(present) @IsUUID() phaseId?: string | null;
  @Optional() @Transform(trim) @IsString() @MaxLength(150) payee?: string;
  @Optional() @IsString() @MaxLength(1000) note?: string;
}
export class PaymentDto {
  @IsDateString() date: string;
  @Matches(AMOUNT) amount: string;
  @Optional() @IsString() @MaxLength(1000) note?: string;
}
export class VoidDto {
  @Transform(trim) @IsString() @Length(2, 500) reason: string;
}
export class ExpenseQuery extends PageQuery {
  @Optional() @IsIn(CATEGORIES) category?: ExpenseCategory;
}

const WITH = { phase: true, createdBy: true, attachments: true } satisfies Prisma.ExpenseInclude;
const presentExpense = (e: Prisma.ExpenseGetPayload<{ include: typeof WITH }>) => ({
  id: e.id, date: toDay(e.date), amount: e.amount.toFixed(3), category: e.category, phaseId: e.phaseId, phase: e.phase?.name ?? null,
  payee: e.payee, note: e.note, by: fullName(e.createdBy), voided: !!e.voidedAt, voidReason: e.voidReason,
  attachments: e.attachments.map(presentFile),
});

@Injectable()
export class MoneyService {
  constructor(private readonly db: Database, private readonly files: Attachments) {}

  summary(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const project = await tx.project.findUnique({ where: { id: projectId }, include: { phases: { orderBy: { sortOrder: 'asc' } } } });
      if (!project) throw notFound();
      const lines = await spending(tx, [projectId]);
      const payments = await tx.clientPayment.findMany({ where: { projectId, voidedAt: null } });
      const unpriced = await tx.attendance.findMany({ where: { projectId, cost: null, hours: { gt: 0 } }, include: { employee: true } });
      const spent = sum(lines.map((l) => l.amount));
      const received = sum(payments.map((p) => p.amount));
      const phases = new Map(project.phases.map((p) => [p.id, p.name]));
      const money = (d: Prisma.Decimal) => d.toFixed(3);
      return {
        currency: project.currency,
        budget: money(project.initialBudget), spent: money(spent), remaining: money(project.initialBudget.minus(spent)),
        contractValue: money(project.contractValue), received: money(received), clientOwes: money(project.contractValue.minus(received)),
        cashBalance: money(received.minus(spent)),
        byCategory: totalsBy(lines, (l) => l.category).sort((a, b) => b[1].comparedTo(a[1])).map(([category, total]) => ({ category, total: money(total) })),
        byPhase: totalsBy(lines, (l) => l.phaseId ?? '').map(([id, total]) => ({ phase: phases.get(id) ?? null, total: money(total) })),
        byMonth: totalsBy(lines, (l) => l.month).sort(([a], [b]) => a.localeCompare(b)).map(([month, total]) => ({ month, total: money(total) })),
        phases: project.phases.map((p) => ({ id: p.id, name: p.name })),
        unpriced: { days: unpriced.length, employees: [...new Set(unpriced.map((u) => fullName(u.employee)))] },
      };
    });
  }

  expenses(actor: Actor, projectId: string, q: ExpenseQuery) {
    const contains = q.search ? { contains: q.search, mode: 'insensitive' as const } : undefined;
    const where: Prisma.ExpenseWhereInput = { projectId, category: q.category, ...(contains && { OR: [{ payee: contains }, { note: contains }] }) };
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.expense.findMany({ where, include: WITH, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], ...paging(q) });
      return { items: rows.map(presentExpense), total: await tx.expense.count({ where }), page: q.page, pageSize: q.pageSize };
    });
  }

  saveExpense(actor: Actor, projectId: string, id: string | null, dto: ExpenseDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.check(tx, actor, projectId, dto.date);
      if (dto.phaseId && !(await tx.projectPhase.count({ where: { id: dto.phaseId, projectId } }))) {
        throw badRequest('INVALID_REFERENCE', 'Choose a phase of the project');
      }
      const before = id ? await this.expense(tx, projectId, id) : null;
      const data = {
        date: fromDay(dto.date), amount: dto.amount, category: dto.category, phaseId: dto.phaseId || null, payee: dto.payee ?? null, note: dto.note ?? null,
      };
      const row = id
        ? await this.changeLive(tx.expense.updateMany({ where: { id, voidedAt: null }, data }), id)
        : (await tx.expense.create({ data: { ...data, companyId: actor.companyId, projectId, createdById: actor.id } })).id;
      await audit(tx, actor, client, {
        action: id ? 'expenses.update' : 'expenses.create', entityType: 'expense', entityId: row,
        before: before ? presentExpense(before) : undefined, after: dto,
      });
      return { id: row };
    });
  }

  async voidExpense(actor: Actor, projectId: string, id: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      await this.expense(tx, projectId, id);
      await this.changeLive(tx.expense.updateMany({ where: { id, voidedAt: null }, data: { voidedAt: new Date(), voidReason: dto.reason } }), id);
      await audit(tx, actor, client, { action: 'expenses.cancel', entityType: 'expense', entityId: id, after: { reason: dto.reason } });
    });
  }

  addReceipt(actor: Actor, projectId: string, id: string, file: Upload | undefined) {
    return this.files.add(actor, { expenseId: id, projectId }, file, async (tx) => {
      await writableProject(tx, projectId);
      if ((await this.expense(tx, projectId, id)).voidedAt) throw conflict('LOCKED', 'This entry was cancelled');
    });
  }

  receipt(actor: Actor, projectId: string, id: string, attachmentId: string): Promise<StreamableFile> {
    return this.files.download(actor, { expenseId: id, projectId }, attachmentId, (tx) => this.expense(tx, projectId, id));
  }

  payments(actor: Actor, projectId: string, q: PageQuery) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.clientPayment.findMany({
        where: { projectId }, include: { createdBy: true }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], ...paging(q),
      });
      const items = rows.map((p) => ({
        id: p.id, date: toDay(p.date), amount: p.amount.toFixed(3), note: p.note, by: fullName(p.createdBy), voided: !!p.voidedAt, voidReason: p.voidReason,
      }));
      return { items, total: await tx.clientPayment.count({ where: { projectId } }), page: q.page, pageSize: q.pageSize };
    });
  }

  addPayment(actor: Actor, projectId: string, dto: PaymentDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.check(tx, actor, projectId, dto.date);
      const row = await tx.clientPayment.create({
        data: { companyId: actor.companyId, projectId, createdById: actor.id, date: fromDay(dto.date), amount: dto.amount, note: dto.note },
      });
      await audit(tx, actor, client, { action: 'payments.create', entityType: 'client_payment', entityId: row.id, after: dto });
      return { id: row.id };
    });
  }

  async voidPayment(actor: Actor, projectId: string, id: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      if (!(await tx.clientPayment.count({ where: { id, projectId } }))) throw notFound();
      await this.changeLive(tx.clientPayment.updateMany({ where: { id, voidedAt: null }, data: { voidedAt: new Date(), voidReason: dto.reason } }), id);
      await audit(tx, actor, client, { action: 'payments.cancel', entityType: 'client_payment', entityId: id, after: { reason: dto.reason } });
    });
  }

  private async check(tx: Tx, actor: Actor, projectId: string, date: string): Promise<void> {
    await writableProject(tx, projectId);
    if (date.slice(0, 10) > addDays(await companyToday(tx, actor.companyId), 1)) throw badRequest('FUTURE_DATE', 'The date is in the future');
  }

  private async expense(tx: Tx, projectId: string, id: string) {
    const row = await tx.expense.findFirst({ where: { id, projectId }, include: WITH });
    if (!row) throw notFound();
    return row;
  }

  /** A cancelled entry stays as it was. */
  private async changeLive(change: Promise<{ count: number }>, id: string): Promise<string> {
    if (!(await change).count) throw conflict('LOCKED', 'This entry was cancelled');
    return id;
  }
}

@ApiTags('money')
@ApiBearerAuth()
@Controller('projects/:id')
export class MoneyController {
  constructor(private readonly money: MoneyService) {}

  @ProjectPermission('projects.view_financials') @Get('money')
  summary(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.money.summary(a, p); }

  @ProjectPermission('expenses.view') @Get('expenses')
  list(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Query() q: ExpenseQuery) { return this.money.expenses(a, p, q); }

  @ProjectPermission('expenses.create') @Post('expenses')
  create(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: ExpenseDto, @ClientInfo() c: Client) {
    return this.money.saveExpense(a, p, null, dto, c);
  }

  @ProjectPermission('expenses.update') @Patch('expenses/:expenseId')
  update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('expenseId', ParseUUIDPipe) id: string, @Body() dto: ExpenseDto, @ClientInfo() c: Client) {
    return this.money.saveExpense(a, p, id, dto, c);
  }

  @ProjectPermission('expenses.delete') @Post('expenses/:expenseId/cancel') @HttpCode(204)
  cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('expenseId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidExpense(a, p, id, dto, c);
  }

  @ProjectPermission('expenses.create') @Post('expenses/:expenseId/attachments') @UseInterceptors(fileUpload())
  upload(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('expenseId', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    return this.money.addReceipt(a, p, id, file);
  }

  @ProjectPermission('expenses.view') @Get('expenses/:expenseId/attachments/:attachmentId')
  download(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('expenseId', ParseUUIDPipe) id: string, @Param('attachmentId', ParseUUIDPipe) file: string) {
    return this.money.receipt(a, p, id, file);
  }

  @ProjectPermission('payments.view') @Get('payments')
  payments(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Query() q: PageQuery) { return this.money.payments(a, p, q); }

  @ProjectPermission('payments.create') @Post('payments')
  pay(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: PaymentDto, @ClientInfo() c: Client) {
    return this.money.addPayment(a, p, dto, c);
  }

  @ProjectPermission('payments.delete') @Post('payments/:paymentId/cancel') @HttpCode(204)
  cancelPayment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('paymentId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidPayment(a, p, id, dto, c);
  }
}
