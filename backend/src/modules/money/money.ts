import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ExpenseCategory, IncomeCategory, PaymentMethod, Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsNotEmpty, IsString, IsUUID, Length, Matches, MaxLength, ValidateIf } from 'class-validator';
import { ProjectPermission, RequirePermission } from '../../access/decorators';
import { Attachments, fileUpload, presentFile } from '../../common/attachments';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { companyToday, fullName, writableProject } from '../../common/lookups';
import { PageQuery, paging } from '../../common/pagination';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import type { Upload } from '../../common/storage';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { supplierFor } from '../suppliers/suppliers';
import { companyCash, worksByProject, wages, paidOf, projectCash, statusOf } from './ledger';
import { Moved, PushService } from '../push/push';
import { postCharges } from './recurring';
import { spending, sum, totalsBy } from './totals';
import { categoryFor } from './categories';

const CATEGORIES = Object.values(ExpenseCategory);
const INCOME = Object.values(IncomeCategory);
const METHODS = Object.values(PaymentMethod);
/** TND has three decimals. Zero is not an entry. */
export const AMOUNT = /^(?!0+(\.0+)?$)\d{1,15}(\.\d{1,3})?$/;
const present = (_: unknown, value: unknown) => value !== null && value !== '' && value !== undefined;

export class ExpenseDto {
  @IsDateString() date: string;
  @Matches(AMOUNT) amount: string;
  @IsIn(CATEGORIES) category: ExpenseCategory;
  /** One of the company's own categories; the expense is then of the kind OTHER. */
  @ValidateIf(present) @IsUUID() customCategoryId?: string | null;
  @ValidateIf(present) @IsUUID() phaseId?: string | null;
  /** A line of the project's works. Left out on a correction, it stays. */
  @ValidateIf(present) @IsUUID() workItemId?: string | null;
  @Optional() @Transform(trim) @IsString() @MaxLength(150) payee?: string;
  /** From the list of suppliers; the name and service then come from there. */
  @ValidateIf(present) @IsUUID() supplierId?: string | null;
  /** What a subcontractor was hired for. */
  @Optional() @Transform(trim) @IsString() @MaxLength(100) service?: string;
  @Optional() @IsString() @MaxLength(100) number?: string;
  @ValidateIf(present) @IsDateString() dueDate?: string | null;
  @Optional() @IsString() @MaxLength(1000) note?: string;
  /** Paid at the time of entry; left out, the expense is still to be paid. Ignored on correction. */
  @Optional() @Matches(AMOUNT) paidAmount?: string;
  @ValidateIf(present) @IsIn(METHODS) method?: PaymentMethod;
}
export class InvoiceDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(150) party: string;
  @Optional() @IsString() @MaxLength(100) number?: string;
  @IsDateString() date: string;
  @ValidateIf(present) @IsDateString() dueDate?: string | null;
  @Matches(AMOUNT) amount: string;
  @Optional() @IsString() @MaxLength(1000) note?: string;
}
export class PaymentDto {
  @IsDateString() date: string;
  @Matches(AMOUNT) amount: string;
  @ValidateIf(present) @IsIn(INCOME) category?: IncomeCategory;
  @ValidateIf(present) @IsIn(METHODS) method?: PaymentMethod;
  /** When a traite falls due. */
  @ValidateIf(present) @IsDateString() dueDate?: string | null;
  @Optional() @Transform(trim) @IsString() @MaxLength(150) party?: string;
  @Optional() @IsString() @MaxLength(100) reference?: string;
  @Optional() @IsString() @MaxLength(1000) note?: string;
  /** Pays (part of) this expense: money out. */
  @ValidateIf(present) @IsUUID() expenseId?: string;
  /** Settles (part of) this client invoice: money in. */
  @ValidateIf(present) @IsUUID() invoiceId?: string;
  /** Pays (part of) this contract work or supplement: money in. */
  @ValidateIf(present) @IsUUID() workItemId?: string;
  /** One of the company's own categories of revenue. */
  @ValidateIf(present) @IsUUID() customCategoryId?: string | null;
}
export class VoidDto {
  @Transform(trim) @IsString() @Length(2, 500) reason: string;
}
export class ChargeDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(150) name: string;
  @Matches(AMOUNT) amount: string;
  @IsIn(CATEGORIES) category: ExpenseCategory;
  @Optional() @IsString() @MaxLength(1000) note?: string;
}
export class NewChargeDto extends ChargeDto {
  /** When it is first due; the day of the month is taken from it. */
  @IsDateString() firstDate: string;
}
export class ExpenseQuery extends PageQuery {
  @Optional() @IsIn(CATEGORIES) category?: ExpenseCategory;
}

/** A project's records, or with `null` the company's own, which belong to no project. */
type Scope = string | null;

const EXPENSE = { customCategory: true, phase: true, createdBy: true, attachments: true, payments: true } satisfies Prisma.ExpenseInclude;
const INVOICE = { createdBy: true, attachments: true, payments: true } satisfies Prisma.ClientInvoiceInclude;
const PAYMENT = { customCategory: true, createdBy: true, attachments: true, expense: true, invoice: true, workItem: true } satisfies Prisma.PaymentInclude;

const money = (d: Prisma.Decimal) => d.toFixed(3);
const settlement = (amount: Prisma.Decimal, payments: { amount: Prisma.Decimal; voidedAt: Date | null }[]) => {
  const paid = paidOf(payments);
  return { paid: money(paid), outstanding: money(Prisma.Decimal.max(0, amount.minus(paid))), status: statusOf(amount, paid) };
};
const presentExpense = (e: Prisma.ExpenseGetPayload<{ include: typeof EXPENSE }>) => ({
  id: e.id, date: toDay(e.date), amount: money(e.amount), category: e.category, customCategoryId: e.customCategoryId, categoryName: e.customCategory?.name ?? null, workItemId: e.workItemId, phaseId: e.phaseId, phase: e.phase?.name ?? null,
  payee: e.payee, supplierId: e.supplierId, service: e.service, number: e.number, dueDate: toDay(e.dueDate), note: e.note, by: fullName(e.createdBy), voided: !!e.voidedAt, voidReason: e.voidReason,
  ...settlement(e.amount, e.payments), attachments: e.attachments.map(presentFile),
});
const presentInvoice = (i: Prisma.ClientInvoiceGetPayload<{ include: typeof INVOICE }>) => ({
  id: i.id, date: toDay(i.date), amount: money(i.amount), party: i.party, number: i.number, dueDate: toDay(i.dueDate), note: i.note,
  by: fullName(i.createdBy), voided: !!i.voidedAt, voidReason: i.voidReason, ...settlement(i.amount, i.payments), attachments: i.attachments.map(presentFile),
});
const presentPayment = (p: Prisma.PaymentGetPayload<{ include: typeof PAYMENT }>) => ({
  id: p.id, categoryName: p.customCategory?.name ?? null, date: toDay(p.date), amount: money(p.amount), direction: p.direction, category: p.category, method: p.method,
  party: p.party ?? p.expense?.payee ?? p.invoice?.party ?? null, work: p.workItem?.name ?? null, reference: p.reference, note: p.note, by: fullName(p.createdBy),
  voided: !!p.voidedAt, voidReason: p.voidReason,
  /** Recorded by a cheque or traite: it is changed on the treasury screen. */
  fromDue: !!p.dueId, attachments: p.attachments.map(presentFile),
});

@Injectable()
export class MoneyService {
  constructor(private readonly db: Database, private readonly files: Attachments, private readonly push: PushService) {}

  summary(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const project = await tx.project.findUnique({ where: { id: projectId }, include: { phases: { orderBy: { sortOrder: 'asc' } } } });
      if (!project) throw notFound();
      const lines = await spending(tx, [projectId]);
      const cash = await projectCash(tx, projectId);
      const unpriced = await tx.attendance.findMany({ where: { projectId, cost: null, hours: { gt: 0 } }, include: { employee: true } });
      const spent = sum(lines.map((l) => l.amount));
      const phases = new Map(project.phases.map((p) => [p.id, p.name]));
      return {
        currency: project.currency,
        budget: money(project.initialBudget), spent: money(spent), remaining: money(project.initialBudget.minus(spent)),
        contractValue: money(project.contractValue), received: money(cash.received), paidOut: money(cash.paidOut),
        cashBalance: money(cash.received.minus(cash.paidOut)), toPay: money(cash.toPay), toReceive: money(cash.toReceive),
        notInvoiced: money(Prisma.Decimal.max(0, project.contractValue.minus(cash.invoiced))),
        byCategory: totalsBy(lines, (l) => l.category).sort((a, b) => b[1].comparedTo(a[1])).map(([category, total]) => ({ category, total: money(total) })),
        byPhase: totalsBy(lines, (l) => l.phaseId ?? '').map(([id, total]) => ({ phase: phases.get(id) ?? null, total: money(total) })),
        byMonth: totalsBy(lines, (l) => l.month).sort(([a], [b]) => a.localeCompare(b)).map(([month, total]) => ({ month, total: money(total) })),
        phases: project.phases.map((p) => ({ id: p.id, name: p.name })),
        unpriced: { days: unpriced.length, employees: [...new Set(unpriced.map((u) => fullName(u.employee)))] },
      };
    });
  }

  charges(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const rows = await tx.recurringExpense.findMany({ where: { stoppedAt: null }, orderBy: { name: 'asc' } });
      return {
        currency, total: money(sum(rows.map((r) => r.amount))),
        items: rows.map((r) => ({ id: r.id, name: r.name, amount: money(r.amount), category: r.category, firstDate: toDay(r.firstDate)!, note: r.note })),
      };
    });
  }

  addCharge(actor: Actor, dto: NewChargeDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      // A year back at most: a typo must not fill the books with old months.
      if (dto.firstDate.slice(0, 10) < addDays(await companyToday(tx, actor.companyId), -366)) throw badRequest('TOO_OLD', 'The first date is more than a year ago');
      const row = await tx.recurringExpense.create({
        data: {
          companyId: actor.companyId, createdById: actor.id, name: dto.name, amount: dto.amount, category: dto.category,
          firstDate: fromDay(dto.firstDate), note: dto.note || null,
        },
      });
      await audit(tx, actor, client, { action: 'charges.create', entityType: 'recurring_expense', entityId: row.id, after: dto });
      await postCharges(tx, actor.companyId);
      return { id: row.id };
    });
  }

  /** A change counts from the next month to be created; what is already in the expenses stays. */
  updateCharge(actor: Actor, id: string, dto: ChargeDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await postCharges(tx, actor.companyId);
      const before = await this.charge(tx, id);
      await tx.recurringExpense.update({ where: { id }, data: { name: dto.name, amount: dto.amount, category: dto.category, note: dto.note || null } });
      await audit(tx, actor, client, { action: 'charges.update', entityType: 'recurring_expense', entityId: id, before: { name: before.name, amount: money(before.amount) }, after: dto });
      return { id };
    });
  }

  async stopCharge(actor: Actor, id: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await postCharges(tx, actor.companyId);
      await this.charge(tx, id);
      await tx.recurringExpense.update({ where: { id }, data: { stoppedAt: new Date() } });
      await audit(tx, actor, client, { action: 'charges.stop', entityType: 'recurring_expense', entityId: id });
    });
  }

  private async charge(tx: Tx, id: string) {
    const row = await tx.recurringExpense.findFirst({ where: { id, stoppedAt: null } });
    if (!row) throw notFound();
    return row;
  }

  /**
   * Every amount spent, one line each, so it can be added up by supplier, project, category or work:
   * what was bought, paid or not, and the days workers were marked present.
   */
  spent(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await postCharges(tx, actor.companyId);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const ours = { project: { currency } };
      const [expenses, days] = await Promise.all([
        tx.expense.findMany({
          where: { voidedAt: null, OR: [{ projectId: null }, ours] },
          include: { project: true, workItem: true, supplier: true, customCategory: true },
        }),
        tx.attendance.findMany({ where: { cost: { gt: 0 }, ...ours }, include: { project: true, employee: true } }),
      ]);
      // A worker's name beside an amount is their salary.
      const names = actor.access.can('employees.manage_salary');
      const lines = [
        ...expenses.map((e) => ({
          date: toDay(e.date)!, amount: money(e.amount), category: e.category as string, categoryName: e.customCategory?.name ?? null,
          supplier: e.supplier?.name ?? e.payee, projectId: e.projectId, project: e.project?.name ?? null,
          workId: e.workItemId, work: e.workItem?.name ?? null, note: e.note,
        })),
        ...days.map((d) => ({
          date: toDay(d.date)!, amount: money(d.cost!), category: 'LABOUR', categoryName: null,
          supplier: names ? fullName(d.employee) : null, projectId: d.projectId, project: d.project.name,
          workId: null, work: null, note: null,
        })),
      ];
      return { currency, lines: lines.sort((a, b) => b.date.localeCompare(a.date)) };
    });
  }

  /** The projects a new entry can name, each with its works. */
  targets(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const projects = await tx.project.findMany({
        where: { archivedAt: null }, orderBy: { name: 'asc' },
        select: { id: true, name: true, workItems: { where: { voidedAt: null }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }], select: { id: true, name: true } } },
      });
      return { projects: projects.filter((p) => actor.access.can('expenses.create', p.id)).map((p) => ({ id: p.id, name: p.name, works: p.workItems })) };
    });
  }

  /** Per project: what we paid, still wait to pay and owe by traite; what came in and is still awaited. */
  statistics(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await postCharges(tx, actor.companyId);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const today = await companyToday(tx, actor.companyId);
      const projects = await tx.project.findMany({ where: { currency }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
      const ours = { voidedAt: null, OR: [{ projectId: null }, { projectId: { in: projects.map((p) => p.id) } }] };
      const [expenses, received, invoices, works, dues, contract, labour] = await Promise.all([
        tx.expense.findMany({ where: ours, include: { payments: true } }),
        tx.payment.findMany({ where: { ...ours, direction: 'IN' } }),
        tx.clientInvoice.findMany({ where: ours, include: { payments: true } }),
        tx.workItem.findMany({ where: { voidedAt: null }, orderBy: [{ date: 'asc' }, { createdAt: 'asc' }] }),
        tx.moneyDue.findMany({ where: { direction: 'PAY', kind: 'TRAITE', voidedAt: null, settledOn: null, dueDate: { not: null } }, orderBy: { dueDate: 'asc' } }),
        worksByProject(tx),
        wages(tx),
      ]);
      const bills = new Map(expenses.map((e) => [e.id, e]));
      // A traite entered on the treasury screen alone belongs to no project.
      const traites = dues.filter((d) => !d.expenseId || bills.has(d.expenseId));
      const zero = new Prisma.Decimal(0);
      const open = (r: { amount: Prisma.Decimal; payments: Parameters<typeof paidOf>[0] }) => Prisma.Decimal.max(zero, r.amount.minus(paidOf(r.payments)));

      const spent = (projectId: string | null) => {
        const mine = expenses.filter((e) => e.projectId === projectId);
        let alert = zero;
        let waiting = zero;
        for (const e of mine) {
          const left = open(e);
          const byTraite = Prisma.Decimal.min(left, sum(traites.filter((d) => d.expenseId === e.id).map((d) => d.amount)));
          alert = alert.plus(byTraite);
          waiting = waiting.plus(left.minus(byTraite));
        }
        if (projectId === null) alert = alert.plus(sum(traites.filter((d) => !d.expenseId).map((d) => d.amount)));
        let paid = sum(mine.map((e) => paidOf(e.payments)));
        if (projectId) {
          waiting = waiting.plus(labour.owed.get(projectId) ?? zero);
          paid = paid.plus(labour.paid.get(projectId) ?? zero);
        }
        return { alert: money(alert), waiting: money(waiting), paid: money(paid) };
      };
      const income = (projectId: string | null) => ({
        paid: money(sum(received.filter((p) => p.projectId === projectId).map((p) => p.amount))),
        waiting: money((projectId && contract.get(projectId)?.toReceive) || sum(invoices.filter((i) => i.projectId === projectId).map(open))),
      });

      return {
        currency,
        traites: traites
          .map((d) => ({
            id: d.id, party: d.party, amount: money(d.amount), dueDate: toDay(d.dueDate)!, late: toDay(d.dueDate)! < today,
            project: projects.find((p) => p.id === (d.expenseId ? bills.get(d.expenseId)!.projectId : null))?.name ?? null,
          })),
        projects: projects.map((p) => ({
          id: p.id, name: p.name, expenses: spent(p.id), revenues: income(p.id),
          works: works.filter((w) => w.projectId === p.id).map((w) => ({
            id: w.id, name: w.name,
            spent: money(sum(expenses.filter((e) => e.workItemId === w.id).map((e) => e.amount))),
            received: money(sum(received.filter((r) => r.workItemId === w.id).map((r) => r.amount))),
          })),
        })),
        company: { expenses: spent(null), revenues: income(null) },
      };
    });
  }

  /** What the caller typed in last, on the company or any project, newest first. */
  recent(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const query = { where: { createdById: actor.id, voidedAt: null }, orderBy: { createdAt: 'desc' as const }, take: 8, include: { project: true, customCategory: true, workItem: true } };
      const expenses = await tx.expense.findMany({ ...query, where: { ...query.where, recurringId: null } });
      const received = await tx.payment.findMany({ ...query, where: { ...query.where, direction: 'IN' } });
      const wagesPaid = await tx.payment.findMany({
        where: { createdById: actor.id, voidedAt: null, direction: 'OUT', employeeId: { not: null } },
        orderBy: { createdAt: 'desc' }, take: 8, include: { employee: true },
      });
      const labour = await tx.customCategory.findFirst({ where: { flow: 'EXPENSE', base: 'LABOUR' } });
      const rows = [
        ...wagesPaid.map((p) => ({ row: { ...p, project: null, workItem: null, customCategory: labour }, flow: 'EXPENSE', who: `${p.employee!.firstName} ${p.employee!.lastName}` })),
        ...expenses.map((e) => ({ row: e, flow: 'EXPENSE', who: e.payee })),
        ...received.map((p) => ({ row: p, flow: 'REVENUE', who: p.party })),
      ].sort((a, b) => b.row.createdAt.getTime() - a.row.createdAt.getTime()).slice(0, 8);
      return {
        items: rows.map(({ row, flow, who }) => ({
          id: row.id, flow, who, date: toDay(row.date)!, amount: money(row.amount), currency: row.project?.currency ?? currency,
          category: row.customCategory?.name ?? null, project: row.project?.name ?? null, work: row.workItem?.name ?? null,
        })),
      };
    });
  }

  companySummary(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await postCharges(tx, actor.companyId);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const c = await companyCash(tx, currency);
      return {
        currency, received: money(c.received), paidOut: money(c.paidOut), balance: money(c.balance),
        toPay: money(c.toPay), toReceive: money(c.toReceive), general: money(c.general), wageAdvances: money(c.wageAdvances),
        other: { received: money(c.other.received), toReceive: money(c.other.toReceive), paidOut: money(c.other.paidOut), toPay: money(c.other.toPay) },
        projects: c.sources
          .map((s) => ({
            id: s.id, name: s.name, archived: s.archived, received: money(s.received), toReceive: money(s.toReceive), notExecuted: money(s.notExecuted),
            paidOut: money(s.paidOut), toPay: money(s.toPay), balance: money(s.received.minus(s.paidOut)),
          }))
          // Archived projects stay only while they explain part of the totals.
          .filter((s) => !s.archived || [s.received, s.toReceive, s.paidOut, s.toPay].some((v) => Number(v))),
      };
    });
  }

  expenses(actor: Actor, scope: Scope, q: ExpenseQuery) {
    const contains = q.search ? { contains: q.search, mode: 'insensitive' as const } : undefined;
    const where: Prisma.ExpenseWhereInput = { projectId: scope, category: q.category, ...(contains && { OR: [{ payee: contains }, { service: contains }, { note: contains }, { number: contains }] }) };
    return this.db.tenant(actor.companyId, async (tx) => {
      if (!scope) await postCharges(tx, actor.companyId);
      const rows = await tx.expense.findMany({ where, include: EXPENSE, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], ...paging(q) });
      return { items: rows.map(presentExpense), total: await tx.expense.count({ where }), page: q.page, pageSize: q.pageSize };
    });
  }

  async saveExpense(actor: Actor, scope: Scope, id: string | null, dto: ExpenseDto, client: Client) {
    let moved: Moved | null = null;
    const saved = await this.db.tenant(actor.companyId, async (tx) => {
      await this.check(tx, actor, scope, dto.date);
      if (dto.phaseId && !(scope && (await tx.projectPhase.count({ where: { id: dto.phaseId, projectId: scope } })))) {
        throw badRequest('INVALID_REFERENCE', 'Choose a phase of the project');
      }
      const amount = new Prisma.Decimal(dto.amount);
      const current = id ? await tx.expense.findFirst({ where: { id, projectId: scope } }) : null;
      const own = dto.customCategoryId ? await categoryFor(tx, dto.customCategoryId, 'EXPENSE', current?.customCategoryId) : null;
      if (own && dto.category !== own.base) throw badRequest('INVALID_REFERENCE', 'The kind does not match the category');
      const supplier = dto.supplierId ? await supplierFor(tx, dto.supplierId, dto.category, own?.id, current?.supplierId) : null;
      const workItemId = dto.workItemId === undefined ? current?.workItemId ?? null : dto.workItemId || null;
      if (workItemId && workItemId !== current?.workItemId && !(scope && (await tx.workItem.count({ where: { id: workItemId, projectId: scope, voidedAt: null } })))) {
        throw badRequest('INVALID_REFERENCE', 'Choose a work of the project');
      }
      // A traite we give is only a promise: nothing is paid until it is marked paid on its day.
      const traite = !id && dto.method === 'TRAITE';
      if (traite && !dto.dueDate) throw badRequest('DUE_DATE_REQUIRED', 'Give the date the traite falls due');
      const data = {
        workItemId,
        date: fromDay(dto.date), amount, customCategoryId: own?.id ?? null, category: dto.category, phaseId: dto.phaseId || null, supplierId: supplier?.id ?? null,
        payee: supplier?.name ?? dto.payee ?? null, service: dto.service || supplier?.service || null,
        number: dto.number || null, dueDate: dto.dueDate ? fromDay(dto.dueDate) : null, note: dto.note ?? null,
      };
      if (!id) {
        if (dto.paidAmount && amount.lt(dto.paidAmount)) throw conflict('OVERPAID', 'The payment is more than what is still owed');
        const row = await tx.expense.create({ data: { ...data, companyId: actor.companyId, projectId: scope, createdById: actor.id } });
        // Whoever records a purchase may say what they paid for it on the spot.
        if (traite) {
          await tx.moneyDue.create({
            data: {
              companyId: actor.companyId, createdById: actor.id, direction: 'PAY', kind: 'TRAITE', expenseId: row.id,
              party: data.payee ?? own?.name ?? 'Traite', number: data.number, amount, dueDate: fromDay(dto.dueDate!),
            },
          });
        } else if (dto.paidAmount) {
          await tx.payment.create({
            data: {
              companyId: actor.companyId, projectId: scope, expenseId: row.id, initial: true, direction: 'OUT', createdById: actor.id,
              date: data.date, amount: dto.paidAmount, method: dto.method || null,
            },
          });
          moved = { direction: 'OUT', amount: dto.paidAmount, party: data.payee, projectId: scope };
        }
        await audit(tx, actor, client, { action: 'expenses.create', entityType: 'expense', entityId: row.id, after: dto });
        return { id: row.id };
      }
      await this.lock(tx, 'expenses', id);
      const before = await this.expense(tx, scope, id);
      const live = before.payments.filter((p) => !p.voidedAt);
      // Paid in full as it was entered: correcting the expense corrects that payment too.
      const entry = live.length === 1 && live[0]!.initial && live[0]!.amount.eq(before.amount) ? live[0]! : null;
      if (!entry && amount.lt(paidOf(live))) throw conflict('BELOW_PAID', 'The amount is less than what was already paid');
      await this.changeLive(tx.expense.updateMany({ where: { id, voidedAt: null }, data }));
      // The traite entered with the expense follows its correction.
      await tx.moneyDue.updateMany({
        where: { expenseId: id, kind: 'TRAITE', amount: before.amount, voidedAt: null, settledOn: null },
        data: { amount, ...(data.dueDate && { dueDate: data.dueDate }) },
      });
      if (entry) await tx.payment.update({ where: { id: entry.id }, data: { amount, date: data.date } });
      await audit(tx, actor, client, { action: 'expenses.update', entityType: 'expense', entityId: id, before: presentExpense(before), after: dto });
      return { id };
    });
    if (moved) this.push.money(actor, moved);
    return saved;
  }

  /** Cancels the expense and what was paid for it; a later payment needs the right to cancel payments. */
  async voidExpense(actor: Actor, scope: Scope, id: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      if (scope) await writableProject(tx, scope);
      await this.lock(tx, 'expenses', id);
      const live = (await this.expense(tx, scope, id)).payments.filter((p) => !p.voidedAt);
      if (live.some((p) => p.dueId)) throw conflict('PAID_BY_DUE', 'Undo the cheque or traite on the treasury screen first');
      if (live.some((p) => !p.initial) && !actor.access.can('payments.delete', scope ?? undefined)) throw forbidden();
      const cancelled = { voidedAt: new Date(), voidReason: dto.reason };
      await this.changeLive(tx.expense.updateMany({ where: { id, voidedAt: null }, data: cancelled }));
      await tx.payment.updateMany({ where: { expenseId: id, voidedAt: null }, data: cancelled });
      await tx.moneyDue.updateMany({ where: { expenseId: id, voidedAt: null, settledOn: null }, data: cancelled });
      await audit(tx, actor, client, { action: 'expenses.cancel', entityType: 'expense', entityId: id, after: { reason: dto.reason } });
    });
  }

  invoices(actor: Actor, scope: Scope, q: PageQuery) {
    const contains = q.search ? { contains: q.search, mode: 'insensitive' as const } : undefined;
    const where: Prisma.ClientInvoiceWhereInput = { projectId: scope, ...(contains && { OR: [{ party: contains }, { number: contains }, { note: contains }] }) };
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.clientInvoice.findMany({ where, include: INVOICE, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], ...paging(q) });
      return { items: rows.map(presentInvoice), total: await tx.clientInvoice.count({ where }), page: q.page, pageSize: q.pageSize };
    });
  }

  saveInvoice(actor: Actor, scope: Scope, id: string | null, dto: InvoiceDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.check(tx, actor, scope, dto.date);
      const data = {
        party: dto.party, number: dto.number || null, date: fromDay(dto.date), dueDate: dto.dueDate ? fromDay(dto.dueDate) : null,
        amount: new Prisma.Decimal(dto.amount), note: dto.note ?? null,
      };
      let row = id;
      let before: object | undefined;
      if (id) {
        await this.lock(tx, 'client_invoices', id);
        const old = await this.invoice(tx, scope, id);
        if (data.amount.lt(paidOf(old.payments))) throw conflict('BELOW_PAID', 'The amount is less than what was already paid');
        before = presentInvoice(old);
        await this.changeLive(tx.clientInvoice.updateMany({ where: { id, voidedAt: null }, data }));
      } else {
        row = (await tx.clientInvoice.create({ data: { ...data, companyId: actor.companyId, projectId: scope, createdById: actor.id } })).id;
      }
      await audit(tx, actor, client, { action: id ? 'invoices.update' : 'invoices.create', entityType: 'client_invoice', entityId: row!, before, after: dto });
      return { id: row };
    });
  }

  async voidInvoice(actor: Actor, scope: Scope, id: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      if (scope) await writableProject(tx, scope);
      await this.lock(tx, 'client_invoices', id);
      // Money received stays received: its payments are cancelled first, deliberately.
      if ((await this.invoice(tx, scope, id)).payments.some((p) => !p.voidedAt)) throw conflict('HAS_PAYMENTS', 'Cancel the payments of this invoice first');
      const cancelled = { voidedAt: new Date(), voidReason: dto.reason };
      await this.changeLive(tx.clientInvoice.updateMany({ where: { id, voidedAt: null }, data: cancelled }));
      await tx.moneyDue.updateMany({ where: { invoiceId: id, voidedAt: null, settledOn: null }, data: cancelled });
      await audit(tx, actor, client, { action: 'invoices.cancel', entityType: 'client_invoice', entityId: id, after: { reason: dto.reason } });
    });
  }

  /** Wages are left to the payroll screens, which are limited to people who may see salaries. */
  payments(actor: Actor, scope: Scope, q: PageQuery) {
    const where: Prisma.PaymentWhereInput = { projectId: scope, employeeId: null };
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.payment.findMany({ where, include: PAYMENT, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], ...paging(q) });
      return { items: rows.map(presentPayment), total: await tx.payment.count({ where }), page: q.page, pageSize: q.pageSize };
    });
  }

  async addPayment(actor: Actor, scope: Scope, dto: PaymentDto, client: Client) {
    let moved: Moved | null = null;
    const saved = await this.db.tenant(actor.companyId, async (tx) => {
      await this.check(tx, actor, scope, dto.date);
      if ([dto.expenseId, dto.invoiceId, dto.workItemId].filter(Boolean).length > 1) throw badRequest('INVALID_REFERENCE', 'A payment settles one thing');
      if (dto.method === 'TRAITE' && !dto.dueDate) throw badRequest('DUE_DATE_REQUIRED', 'Give the date the traite falls due');
      if (dto.expenseId) {
        await this.lock(tx, 'expenses', dto.expenseId);
        const bill = await this.expense(tx, scope, dto.expenseId);
        this.mustOwe(bill, dto.amount);
        // Paying a bill by traite schedules it; it is paid once marked so.
        if (dto.method === 'TRAITE') {
          const promised = await tx.moneyDue.findMany({ where: { expenseId: bill.id, voidedAt: null, settledOn: null } });
          if (bill.amount.minus(paidOf(bill.payments)).minus(sum(promised.map((d) => d.amount))).lt(dto.amount)) throw conflict('OVERPAID', 'The payment is more than what is still owed');
          const due = await tx.moneyDue.create({
            data: {
              companyId: actor.companyId, createdById: actor.id, direction: 'PAY', kind: 'TRAITE', expenseId: bill.id,
              party: dto.party || bill.payee || bill.customCategory?.name || 'Traite', number: dto.reference || null, note: dto.note || null,
              amount: dto.amount, dueDate: fromDay(dto.dueDate!),
            },
          });
          await audit(tx, actor, client, { action: 'treasury.create', entityType: 'company', entityId: actor.companyId, after: dto });
          return { id: due.id };
        }
      }
      if (dto.invoiceId) {
        await this.lock(tx, 'client_invoices', dto.invoiceId);
        this.mustOwe(await this.invoice(tx, scope, dto.invoiceId), dto.amount);
      }
      if (dto.workItemId) {
        await this.lock(tx, 'work_items', dto.workItemId);
        const work = scope && (await tx.workItem.findFirst({ where: { id: dto.workItemId, projectId: scope }, include: { payments: true } }));
        if (!work) throw notFound();
        this.mustOwe(work, dto.amount);
      }
      const out = !!dto.expenseId;
      if (dto.customCategoryId && out) throw badRequest('INVALID_REFERENCE', 'A category of revenue is for money received');
      const own = dto.customCategoryId ? await categoryFor(tx, dto.customCategoryId, 'REVENUE') : null;
      const row = await tx.payment.create({
        data: {
          companyId: actor.companyId, projectId: scope, createdById: actor.id, direction: out ? 'OUT' : 'IN',
          category: out ? null : dto.category || (scope ? 'CLIENT' : 'OTHER_REVENUE'), method: dto.method || null,
          date: fromDay(dto.date), amount: dto.amount, party: dto.party || null, reference: dto.reference || null, note: dto.note ?? null,
          dueDate: dto.method === 'TRAITE' ? fromDay(dto.dueDate!) : null,
          expenseId: dto.expenseId || null, invoiceId: dto.invoiceId || null, workItemId: dto.workItemId || null, customCategoryId: own?.id ?? null,
        },
      });
      await audit(tx, actor, client, { action: 'payments.create', entityType: 'payment', entityId: row.id, after: dto });
      moved = { direction: out ? 'OUT' : 'IN', amount: dto.amount, party: dto.party, projectId: scope };
      return { id: row.id };
    });
    if (moved) this.push.money(actor, moved);
    return saved;
  }

  async voidPayment(actor: Actor, scope: Scope, id: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      if (scope) await writableProject(tx, scope);
      const row = await this.payment(tx, scope, id);
      if (row.dueId) throw conflict('PAID_BY_DUE', 'Undo the cheque or traite on the treasury screen first');
      await this.changeLive(tx.payment.updateMany({ where: { id, voidedAt: null }, data: { voidedAt: new Date(), voidReason: dto.reason } }));
      await audit(tx, actor, client, { action: 'payments.cancel', entityType: 'payment', entityId: id, after: { reason: dto.reason } });
    });
  }

  addDocument(actor: Actor, scope: Scope, kind: Kind, id: string, file: Upload | undefined) {
    return this.files.add(actor, this.owner(scope, kind, id), file, async (tx) => {
      if (scope) await writableProject(tx, scope);
      if ((await this.record(tx, scope, kind, id)).voidedAt) throw conflict('LOCKED', 'This entry was cancelled');
    });
  }

  document(actor: Actor, scope: Scope, kind: Kind, id: string, attachmentId: string): Promise<StreamableFile> {
    return this.files.download(actor, this.owner(scope, kind, id), attachmentId, (tx) => this.record(tx, scope, kind, id));
  }

  private owner(projectId: Scope, kind: Kind, id: string) {
    return kind === 'expense' ? { expenseId: id, projectId } : kind === 'invoice' ? { invoiceId: id, projectId } : { paymentId: id, projectId };
  }

  private record(tx: Tx, scope: Scope, kind: Kind, id: string): Promise<{ voidedAt: Date | null }> {
    return kind === 'expense' ? this.expense(tx, scope, id) : kind === 'invoice' ? this.invoice(tx, scope, id) : this.payment(tx, scope, id);
  }

  private async check(tx: Tx, actor: Actor, scope: Scope, date: string): Promise<void> {
    if (scope) await writableProject(tx, scope);
    if (date.slice(0, 10) > addDays(await companyToday(tx, actor.companyId), 1)) throw badRequest('FUTURE_DATE', 'The date is in the future');
  }

  /** Holds the row so two payments entered at once cannot both fit into the same remainder. */
  private async lock(tx: Tx, table: 'expenses' | 'client_invoices' | 'work_items', id: string): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid FOR UPDATE`;
  }

  private mustOwe(target: { amount: Prisma.Decimal; voidedAt: Date | null; payments: { amount: Prisma.Decimal; voidedAt: Date | null }[] }, amount: string): void {
    if (target.voidedAt) throw conflict('LOCKED', 'This entry was cancelled');
    if (target.amount.minus(paidOf(target.payments)).lt(amount)) throw conflict('OVERPAID', 'The payment is more than what is still owed');
  }

  private async expense(tx: Tx, projectId: Scope, id: string) {
    const row = await tx.expense.findFirst({ where: { id, projectId }, include: EXPENSE });
    if (!row) throw notFound();
    return row;
  }

  private async invoice(tx: Tx, projectId: Scope, id: string) {
    const row = await tx.clientInvoice.findFirst({ where: { id, projectId }, include: INVOICE });
    if (!row) throw notFound();
    return row;
  }

  private async payment(tx: Tx, projectId: Scope, id: string) {
    const row = await tx.payment.findFirst({ where: { id, projectId, employeeId: null } });
    if (!row) throw notFound();
    return row;
  }

  /** A cancelled entry stays as it was. */
  private async changeLive(change: Promise<{ count: number }>): Promise<void> {
    if (!(await change).count) throw conflict('LOCKED', 'This entry was cancelled');
  }
}

type Kind = 'expense' | 'invoice' | 'payment';

@ApiTags('money')
@ApiBearerAuth()
@Controller('projects/:id')
export class MoneyController {
  constructor(private readonly money: MoneyService) {}

  @ProjectPermission('projects.view_financials') @Get('money')
  summary(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.money.summary(a, p); }

  @ProjectPermission('expenses.view') @Get('expenses')
  listExpenses(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Query() q: ExpenseQuery) {
    return this.money.expenses(a, p, q);
  }

  @ProjectPermission('expenses.create') @Post('expenses')
  createExpense(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: ExpenseDto, @ClientInfo() c: Client) {
    return this.money.saveExpense(a, p, null, dto, c);
  }

  @ProjectPermission('expenses.update') @Patch('expenses/:itemId')
  updateExpense(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: ExpenseDto, @ClientInfo() c: Client) {
    return this.money.saveExpense(a, p, id, dto, c);
  }

  @ProjectPermission('expenses.delete') @Post('expenses/:itemId/cancel') @HttpCode(204)
  cancelExpense(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidExpense(a, p, id, dto, c);
  }

  @ProjectPermission('expenses.create') @Post('expenses/:itemId/attachments') @UseInterceptors(fileUpload())
  uploadReceipt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    return this.money.addDocument(a, p, 'expense', id, file);
  }

  @ProjectPermission('expenses.view') @Get('expenses/:itemId/attachments/:fileId')
  receipt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) file: string) {
    return this.money.document(a, p, 'expense', id, file);
  }

  @ProjectPermission('invoices.view') @Get('invoices')
  listInvoices(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Query() q: PageQuery) {
    return this.money.invoices(a, p, q);
  }

  @ProjectPermission('invoices.create') @Post('invoices')
  createInvoice(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: InvoiceDto, @ClientInfo() c: Client) {
    return this.money.saveInvoice(a, p, null, dto, c);
  }

  @ProjectPermission('invoices.update') @Patch('invoices/:itemId')
  updateInvoice(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: InvoiceDto, @ClientInfo() c: Client) {
    return this.money.saveInvoice(a, p, id, dto, c);
  }

  @ProjectPermission('invoices.delete') @Post('invoices/:itemId/cancel') @HttpCode(204)
  cancelInvoice(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidInvoice(a, p, id, dto, c);
  }

  @ProjectPermission('invoices.create') @Post('invoices/:itemId/attachments') @UseInterceptors(fileUpload())
  uploadInvoice(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    return this.money.addDocument(a, p, 'invoice', id, file);
  }

  @ProjectPermission('invoices.view') @Get('invoices/:itemId/attachments/:fileId')
  invoiceDocument(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) file: string) {
    return this.money.document(a, p, 'invoice', id, file);
  }

  @ProjectPermission('payments.view') @Get('payments')
  listPayments(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Query() q: PageQuery) {
    return this.money.payments(a, p, q);
  }

  @ProjectPermission('payments.create') @Post('payments')
  createPayment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: PaymentDto, @ClientInfo() c: Client) {
    return this.money.addPayment(a, p, dto, c);
  }

  @ProjectPermission('payments.delete') @Post('payments/:itemId/cancel') @HttpCode(204)
  cancelPayment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidPayment(a, p, id, dto, c);
  }

  @ProjectPermission('payments.create') @Post('payments/:itemId/attachments') @UseInterceptors(fileUpload())
  uploadProof(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    return this.money.addDocument(a, p, 'payment', id, file);
  }

  @ProjectPermission('payments.view') @Get('payments/:itemId/attachments/:fileId')
  proof(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('itemId', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) file: string) {
    return this.money.document(a, p, 'payment', id, file);
  }
}

@ApiTags('money')
@ApiBearerAuth()
@Controller('finance')
export class CompanyMoneyController {
  constructor(private readonly money: MoneyService) {}

  @RequirePermission('payments.view') @Get('summary')
  summary(@CurrentActor() a: Actor) { return this.money.companySummary(a); }

  @RequirePermission('expenses.create') @Get('targets')
  targets(@CurrentActor() a: Actor) { return this.money.targets(a); }

  @RequirePermission('expenses.view') @Get('spending')
  spending(@CurrentActor() a: Actor) { return this.money.spent(a); }

  @RequirePermission('payments.view') @Get('statistics')
  statistics(@CurrentActor() a: Actor) { return this.money.statistics(a); }

  @RequirePermission('expenses.create') @Get('recent')
  recent(@CurrentActor() a: Actor) { return this.money.recent(a); }

  @RequirePermission('expenses.view') @Get('charges')
  charges(@CurrentActor() a: Actor) { return this.money.charges(a); }

  @RequirePermission('expenses.create') @Post('charges')
  createCharge(@CurrentActor() a: Actor, @Body() dto: NewChargeDto, @ClientInfo() c: Client) {
    return this.money.addCharge(a, dto, c);
  }

  @RequirePermission('expenses.update') @Patch('charges/:itemId')
  updateCharge(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: ChargeDto, @ClientInfo() c: Client) {
    return this.money.updateCharge(a, id, dto, c);
  }

  @RequirePermission('expenses.delete') @Post('charges/:itemId/stop') @HttpCode(204)
  stopCharge(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @ClientInfo() c: Client) {
    return this.money.stopCharge(a, id, c);
  }

  @RequirePermission('expenses.view') @Get('expenses')
  listExpenses(@CurrentActor() a: Actor, @Query() q: ExpenseQuery) {
    return this.money.expenses(a, null, q);
  }

  @RequirePermission('expenses.create') @Post('expenses')
  createExpense(@CurrentActor() a: Actor, @Body() dto: ExpenseDto, @ClientInfo() c: Client) {
    return this.money.saveExpense(a, null, null, dto, c);
  }

  @RequirePermission('expenses.update') @Patch('expenses/:itemId')
  updateExpense(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: ExpenseDto, @ClientInfo() c: Client) {
    return this.money.saveExpense(a, null, id, dto, c);
  }

  @RequirePermission('expenses.delete') @Post('expenses/:itemId/cancel') @HttpCode(204)
  cancelExpense(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidExpense(a, null, id, dto, c);
  }

  @RequirePermission('expenses.create') @Post('expenses/:itemId/attachments') @UseInterceptors(fileUpload())
  uploadReceipt(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    return this.money.addDocument(a, null, 'expense', id, file);
  }

  @RequirePermission('expenses.view') @Get('expenses/:itemId/attachments/:fileId')
  receipt(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) file: string) {
    return this.money.document(a, null, 'expense', id, file);
  }

  @RequirePermission('invoices.view') @Get('invoices')
  listInvoices(@CurrentActor() a: Actor, @Query() q: PageQuery) {
    return this.money.invoices(a, null, q);
  }

  @RequirePermission('invoices.create') @Post('invoices')
  createInvoice(@CurrentActor() a: Actor, @Body() dto: InvoiceDto, @ClientInfo() c: Client) {
    return this.money.saveInvoice(a, null, null, dto, c);
  }

  @RequirePermission('invoices.update') @Patch('invoices/:itemId')
  updateInvoice(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: InvoiceDto, @ClientInfo() c: Client) {
    return this.money.saveInvoice(a, null, id, dto, c);
  }

  @RequirePermission('invoices.delete') @Post('invoices/:itemId/cancel') @HttpCode(204)
  cancelInvoice(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidInvoice(a, null, id, dto, c);
  }

  @RequirePermission('invoices.create') @Post('invoices/:itemId/attachments') @UseInterceptors(fileUpload())
  uploadInvoice(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    return this.money.addDocument(a, null, 'invoice', id, file);
  }

  @RequirePermission('invoices.view') @Get('invoices/:itemId/attachments/:fileId')
  invoiceDocument(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) file: string) {
    return this.money.document(a, null, 'invoice', id, file);
  }

  @RequirePermission('payments.view') @Get('payments')
  listPayments(@CurrentActor() a: Actor, @Query() q: PageQuery) {
    return this.money.payments(a, null, q);
  }

  @RequirePermission('payments.create') @Post('payments')
  createPayment(@CurrentActor() a: Actor, @Body() dto: PaymentDto, @ClientInfo() c: Client) {
    return this.money.addPayment(a, null, dto, c);
  }

  @RequirePermission('payments.delete') @Post('payments/:itemId/cancel') @HttpCode(204)
  cancelPayment(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.money.voidPayment(a, null, id, dto, c);
  }

  @RequirePermission('payments.create') @Post('payments/:itemId/attachments') @UseInterceptors(fileUpload())
  uploadProof(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @UploadedFile() file?: Upload) {
    return this.money.addDocument(a, null, 'payment', id, file);
  }

  @RequirePermission('payments.view') @Get('payments/:itemId/attachments/:fileId')
  proof(@CurrentActor() a: Actor, @Param('itemId', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) file: string) {
    return this.money.document(a, null, 'payment', id, file);
  }
}
