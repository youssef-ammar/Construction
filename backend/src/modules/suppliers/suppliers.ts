import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma, Supplier } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsString, Length, MaxLength } from 'class-validator';
import type { Action } from '../../access/catalog';
import { Authenticated } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { fromDay, toDay } from '../../common/dates';
import { badRequest, forbidden, notFound } from '../../common/errors';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { paidOf, statusOf } from '../money/ledger';
import { sum } from '../money/totals';
import { linkDefault } from '../money/categories';

/** The kinds of expense that are owed to someone on the list. */
export const SUPPLIER_KINDS = ['MATERIALS', 'SUBCONTRACTOR'] as const;
export type SupplierKind = (typeof SUPPLIER_KINDS)[number];

export class SupplierDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  /** What a subcontractor does: plumbing, electricity... */
  @Optional() @Transform(trim) @IsString() @MaxLength(100) service?: string;
  @Optional() @Transform(trim) @IsString() @MaxLength(40) phone?: string;
  @Optional() @IsString() @MaxLength(1000) note?: string;
}
export class NewSupplierDto extends SupplierDto {
  @IsIn(SUPPLIER_KINDS) kind: SupplierKind;
}
export class SupplierPeriodDto {
  @Optional() @IsDateString() from?: string;
  @Optional() @IsDateString() to?: string;
}

const HISTORY = 200;
const money = (d: Prisma.Decimal) => d.toFixed(3);
const zero = new Prisma.Decimal(0);
const present = (s: Supplier) => ({ id: s.id, kind: s.kind as SupplierKind, name: s.name, service: s.service, phone: s.phone, note: s.note, archived: !!s.archivedAt });

@Injectable()
export class SuppliersService {
  constructor(private readonly db: Database) {}

  /** Everyone on the list with what was bought from them, on the projects the caller may see. */
  list(actor: Actor, period: SupplierPeriodDto) {
    this.allow(actor, 'view');
    return this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const suppliers = await tx.supplier.findMany({ orderBy: { name: 'asc' } });
      const expenses = await tx.expense.findMany({ where: { AND: [await this.visible(tx, actor, currency, period), { supplierId: { not: null } }] }, include: { payments: true } });
      const bySupplier = new Map<string, typeof expenses>();
      for (const e of expenses) bySupplier.set(e.supplierId!, [...(bySupplier.get(e.supplierId!) ?? []), e]);
      return {
        currency,
        items: suppliers
          .map((s) => ({ ...present(s), ...this.totals(bySupplier.get(s.id) ?? []) }))
          .sort((a, b) => Number(b.total) - Number(a.total) || a.name.localeCompare(b.name)),
      };
    });
  }

  get(actor: Actor, id: string, period: SupplierPeriodDto) {
    this.allow(actor, 'view');
    return this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const supplier = await this.find(tx, id);
      const expenses = await tx.expense.findMany({
        where: { AND: [await this.visible(tx, actor, currency, period), { supplierId: id }] },
        include: { payments: true, project: true }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      });
      const projects = new Map<string, { id: string | null; name: string | null; total: Prisma.Decimal }>();
      for (const e of expenses) {
        const p = projects.get(e.projectId ?? '') ?? { id: e.projectId, name: e.project?.name ?? null, total: zero };
        projects.set(e.projectId ?? '', { ...p, total: p.total.plus(e.amount) });
      }
      return {
        ...present(supplier), currency, ...this.totals(expenses),
        projects: [...projects.values()].sort((a, b) => b.total.comparedTo(a.total)).map((p) => ({ ...p, total: money(p.total) })),
        expenses: expenses.slice(0, HISTORY).map((e) => {
          const paid = paidOf(e.payments);
          return {
            id: e.id, date: toDay(e.date)!, projectId: e.projectId, project: e.project?.name ?? null, service: e.service, number: e.number, note: e.note,
            amount: money(e.amount), outstanding: money(Prisma.Decimal.max(0, e.amount.minus(paid))), status: statusOf(e.amount, paid),
          };
        }),
      };
    });
  }

  create(actor: Actor, dto: NewSupplierDto, client: Client) {
    this.allow(actor, 'create');
    return this.db.tenant(actor.companyId, async (tx) => {
      const data = this.data(dto);
      // Adding someone who was put away brings them back, with their history.
      const away = await tx.supplier.findFirst({ where: { kind: dto.kind, name: { equals: dto.name, mode: 'insensitive' }, archivedAt: { not: null } } });
      const row = away
        ? await tx.supplier.update({ where: { id: away.id }, data: { ...data, archivedAt: null } })
        : await tx.supplier.create({ data: { ...data, kind: dto.kind, companyId: actor.companyId } });
      await linkDefault(tx, actor.companyId, row);
      await audit(tx, actor, client, { action: 'suppliers.create', entityType: 'supplier', entityId: row.id, after: dto });
      return present(row);
    });
  }

  update(actor: Actor, id: string, dto: SupplierDto, client: Client) {
    this.allow(actor, 'update');
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = await this.find(tx, id);
      const row = await tx.supplier.update({ where: { id }, data: this.data(dto) });
      // Expenses carry the name too, for every screen that lists them.
      if (before.name !== row.name) await tx.expense.updateMany({ where: { supplierId: id }, data: { payee: row.name } });
      await audit(tx, actor, client, { action: 'suppliers.update', entityType: 'supplier', entityId: id, before: present(before), after: dto });
      return present(row);
    });
  }

  /** Someone with expenses is put away, so the history stays; anyone else is deleted. */
  async remove(actor: Actor, id: string, client: Client): Promise<void> {
    this.allow(actor, 'delete');
    await this.db.tenant(actor.companyId, async (tx) => {
      const before = await this.find(tx, id);
      if (await tx.expense.count({ where: { supplierId: id } })) await tx.supplier.update({ where: { id }, data: { archivedAt: new Date() } });
      else await tx.supplier.delete({ where: { id } });
      await audit(tx, actor, client, { action: 'suppliers.remove', entityType: 'supplier', entityId: id, before: present(before) });
    });
  }

  private data(dto: SupplierDto) {
    return { name: dto.name, service: dto.service || null, phone: dto.phone || null, note: dto.note || null };
  }

  private totals(expenses: { amount: Prisma.Decimal; payments: Parameters<typeof paidOf>[0] }[]) {
    const total = sum(expenses.map((e) => e.amount));
    const paid = sum(expenses.map((e) => paidOf(e.payments)));
    return { count: expenses.length, total: money(total), paid: money(paid), outstanding: money(total.minus(paid)) };
  }

  private async visible(tx: Tx, actor: Actor, currency: string, period: SupplierPeriodDto): Promise<Prisma.ExpenseWhereInput> {
    if (period.from && period.to && period.to < period.from) throw badRequest('INVALID_DATES', 'The end date is before the start date');
    const projects = (await tx.project.findMany({ where: { currency }, select: { id: true } })).map((p) => p.id).filter((id) => actor.access.can('expenses.view', id));
    return {
      voidedAt: null, OR: [{ projectId: { in: projects } }, ...(actor.access.can('expenses.view') ? [{ projectId: null }] : [])],
      date: { ...(period.from && { gte: fromDay(period.from) }), ...(period.to && { lte: fromDay(period.to) }) },
    };
  }

  private async find(tx: Tx, id: string): Promise<Supplier> {
    const row = await tx.supplier.findUnique({ where: { id } });
    if (!row) throw notFound();
    return row;
  }

  /** The list is shared by the company: whoever handles expenses anywhere may use it the same way. */
  private allow(actor: Actor, action: Extract<Action, 'view' | 'create' | 'update' | 'delete'>): void {
    const anywhere = (scope: { all: boolean; ids?: string[] }) => scope.all || !!scope.ids?.length;
    const { access } = actor;
    if (!anywhere(access.projectScope(`suppliers.${action}`)) && !anywhere(access.projectScope(`expenses.${action}`))) throw forbidden();
  }
}

/** The supplier of an expense, who must be on the list for that kind of expense. */
export async function supplierFor(tx: Tx, id: string, category: string, categoryId?: string | null, current?: string | null): Promise<Supplier> {
  const row = await tx.supplier.findUnique({ where: { id }, include: { categories: true } });
  // Theirs by kind, by being in the category chosen, or already named on this expense.
  if (!row || !((category !== 'OTHER' && row.kind === category) || row.id === current || row.categories.some((c) => c.categoryId === categoryId))) throw badRequest('INVALID_REFERENCE', 'Choose a supplier from the list');
  return row;
}

@ApiTags('suppliers')
@ApiBearerAuth()
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  /** Signed-in is enough to call; the service checks the caller's rights on any project. */
  @Authenticated() @Get()
  list(@CurrentActor() a: Actor, @Query() q: SupplierPeriodDto) { return this.suppliers.list(a, q); }

  @Authenticated() @Get(':id')
  get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Query() q: SupplierPeriodDto) { return this.suppliers.get(a, id, q); }

  @Authenticated() @Post()
  create(@CurrentActor() a: Actor, @Body() dto: NewSupplierDto, @ClientInfo() c: Client) { return this.suppliers.create(a, dto, c); }

  @Authenticated() @Patch(':id')
  update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SupplierDto, @ClientInfo() c: Client) { return this.suppliers.update(a, id, dto, c); }

  @Authenticated() @Delete(':id') @HttpCode(204)
  remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.suppliers.remove(a, id, c); }
}
