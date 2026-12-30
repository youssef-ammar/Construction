import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';
import { CategoryFlow, ExpenseCategory, Supplier } from '@prisma/client';
import { Authenticated } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { toDay } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { companyToday } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { trim } from '../auth/dto';
import { sum } from './totals';

export class CategoryDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(60) name: string;
}
export class NewCategoryDto extends CategoryDto {
  @ValidateIf((_, v) => v !== undefined) @IsIn(Object.values(CategoryFlow)) flow?: CategoryFlow;
}
/** Someone already on the list, by id, or a name to add. */
export class ProviderDto {
  @ValidateIf((d: ProviderDto) => !d.name) @IsUUID() supplierId?: string;
  @ValidateIf((d: ProviderDto) => !d.supplierId) @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(150) name?: string;
  @ValidateIf((_, v) => !!v) @Transform(trim) @IsString() @MaxLength(40) phone?: string;
}

/** Main d'œuvre is always there: its providers are the workers. */
async function labourCategory(tx: Tx, companyId: string): Promise<void> {
  if (await tx.customCategory.findFirst({ where: { flow: 'EXPENSE', base: 'LABOUR', archivedAt: null } })) return;
  const name = 'Main d’œuvre';
  const same = await tx.customCategory.findFirst({ where: { flow: 'EXPENSE', name: { equals: name, mode: 'insensitive' } } });
  if (same) await tx.customCategory.update({ where: { id: same.id }, data: { base: 'LABOUR', archivedAt: null } });
  else await tx.customCategory.createMany({ data: [{ companyId, name, base: 'LABOUR' }], skipDuplicates: true });
}

const DEFAULT_NAMES: Partial<Record<ExpenseCategory, string>> = { MATERIALS: 'Matériaux', SUBCONTRACTOR: 'Sous-traitance' };

/** A provider entered by kind, from the Fournisseurs screen or an expense form, joins the category of that kind. */
export async function linkDefault(tx: Tx, companyId: string, supplier: Pick<Supplier, 'id' | 'kind'>): Promise<void> {
  const name = DEFAULT_NAMES[supplier.kind];
  if (!name) return;
  const category =
    (await tx.customCategory.findFirst({ where: { companyId, flow: 'EXPENSE', base: supplier.kind } })) ??
    (await tx.customCategory.findFirst({ where: { companyId, flow: 'EXPENSE', name: { equals: name, mode: 'insensitive' } } })) ??
    (await tx.customCategory.create({ data: { companyId, name, base: supplier.kind } }));
  if (category.base !== supplier.kind) await tx.customCategory.update({ where: { id: category.id }, data: { base: supplier.kind } });
  await tx.categorySupplier.createMany({ data: [{ companyId, categoryId: category.id, supplierId: supplier.id }], skipDuplicates: true });
}

/** The category of an expense, which may be one that was put away only if the expense already had it. */
export async function categoryFor(tx: Tx, id: string, flow: CategoryFlow, current?: string | null) {
  const row = await tx.customCategory.findUnique({ where: { id } });
  if (!row || row.flow !== flow || (row.archivedAt && row.id !== current)) throw badRequest('INVALID_REFERENCE', 'Choose a category from the list');
  return row;
}

@Injectable()
export class CategoriesService {
  constructor(private readonly db: Database) {}

  /** Each category with what was spent on it, for the company and the projects the caller may see. */
  list(actor: Actor) {
    this.allow(actor, 'view');
    return this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const month = (await companyToday(tx, actor.companyId)).slice(0, 7);
      const projects = (await tx.project.findMany({ where: { currency }, select: { id: true } })).map((p) => p.id).filter((id) => actor.access.can('expenses.view', id));
      await labourCategory(tx, actor.companyId);
      const rows = await tx.customCategory.findMany({ orderBy: { name: 'asc' }, include: { suppliers: { include: { supplier: true } } } });
      const where = (action: 'expenses' | 'payments') => ({
        voidedAt: null,
        OR: [{ projectId: { in: projects.filter((id) => actor.access.can(`${action}.view`, id)) } }, ...(actor.access.can(`${action}.view`) ? [{ projectId: null }] : [])],
      });
      const expenses = await tx.expense.findMany({ where: where('expenses'), include: { payments: true } });
      const labour = actor.access.can('employees.manage_salary') ? await this.workers(tx) : { suppliers: [], paid: [] };
      const received = await tx.payment.findMany({ where: { ...where('payments'), direction: 'IN', customCategoryId: { not: null } }, select: { customCategoryId: true, amount: true, date: true } });
      return {
        currency,
        items: rows.map((c) => {
          // Expenses entered by kind, with no category named, count for the category of that kind.
          const own = c.flow === 'REVENUE'
            ? received.filter((p) => p.customCategoryId === c.id)
            : [
                ...expenses.filter((e) => e.customCategoryId === c.id || (!e.customCategoryId && c.base !== 'OTHER' && e.category === c.base)),
                ...(c.base === 'LABOUR' ? labour.paid : []),
              ];
          const bought = (supplierId: string) => expenses.filter((e) => e.supplierId === supplierId && (e.customCategoryId === c.id || (!e.customCategoryId && e.category === c.base)));
          return {
            id: c.id, name: c.name, flow: c.flow, base: c.base, archived: !!c.archivedAt,
            month: sum(own.filter((e) => toDay(e.date)!.startsWith(month)).map((e) => e.amount)).toFixed(3),
            total: sum(own.map((e) => e.amount)).toFixed(3),
            suppliers: c.base === 'LABOUR' ? labour.suppliers : c.suppliers
              .map(({ supplier: p }) => {
                const own = bought(p.id);
                const total = sum(own.map((e) => e.amount));
                const paid = sum(own.flatMap((e) => e.payments).filter((x) => !x.voidedAt).map((x) => x.amount));
                return { id: p.id, name: p.name, phone: p.phone, archived: !!p.archivedAt, total: total.toFixed(3), outstanding: total.minus(paid).toFixed(3) };
              })
              .filter((p) => !p.archived)
              .sort((a, b) => a.name.localeCompare(b.name)),
          };
        }),
      };
    });
  }

  /** The workers, with what each has been paid and is still owed. */
  private async workers(tx: Tx) {
    const rows = await tx.employee.findMany({
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      include: { payments: { where: { voidedAt: null } }, bonuses: { where: { voidedAt: null } }, rel_Attendance_employee: true },
    });
    return {
      paid: rows.flatMap((w) => w.payments),
      suppliers: rows.filter((w) => w.status !== 'TERMINATED').map((w) => {
        const paid = sum(w.payments.map((p) => p.amount));
        const earned = sum([...w.rel_Attendance_employee.flatMap((d) => (d.cost ? [d.cost] : [])), ...w.bonuses.map((b) => b.amount)]);
        return { id: w.id, name: `${w.firstName} ${w.lastName}`, phone: w.phone, archived: false, total: paid.toFixed(3), outstanding: earned.minus(paid).toFixed(3) };
      }),
    };
  }

  addProvider(actor: Actor, id: string, dto: ProviderDto, client: Client) {
    this.allow(actor, 'create');
    return this.db.tenant(actor.companyId, async (tx) => {
      const category = await this.find(tx, id);
      if (category.base === 'LABOUR') throw badRequest('INVALID_REFERENCE', 'Workers are added as workers');
      if (category.flow !== 'EXPENSE') throw badRequest('INVALID_REFERENCE', 'Only categories of expense have providers');
      // One person is one provider: a name already on the list is reused, whatever it was first added as.
      let supplier = dto.supplierId
        ? await tx.supplier.findUnique({ where: { id: dto.supplierId } })
        : await tx.supplier.findFirst({ where: { name: { equals: dto.name, mode: 'insensitive' } } });
      if (!supplier && dto.supplierId) throw notFound();
      supplier = supplier
        ? await tx.supplier.update({ where: { id: supplier.id }, data: { archivedAt: null, ...(dto.phone && { phone: dto.phone }) } })
        : await tx.supplier.create({ data: { companyId: actor.companyId, kind: category.base, name: dto.name!, phone: dto.phone || null } });
      await tx.categorySupplier.createMany({ data: [{ companyId: actor.companyId, categoryId: id, supplierId: supplier.id }], skipDuplicates: true });
      await audit(tx, actor, client, { action: 'categories.provider_add', entityType: 'expense_category', entityId: id, after: { supplierId: supplier.id, name: supplier.name } });
      return { id: supplier.id, name: supplier.name };
    });
  }

  /** Takes the provider out of this category only; their history and their other categories stay. */
  async removeProvider(actor: Actor, id: string, supplierId: string, client: Client): Promise<void> {
    this.allow(actor, 'delete');
    await this.db.tenant(actor.companyId, async (tx) => {
      const { count } = await tx.categorySupplier.deleteMany({ where: { categoryId: id, supplierId } });
      if (!count) throw notFound();
      await audit(tx, actor, client, { action: 'categories.provider_remove', entityType: 'expense_category', entityId: id, before: { supplierId } });
    });
  }

  create(actor: Actor, { name, flow = 'EXPENSE' }: NewCategoryDto, client: Client) {
    this.allow(actor, 'create');
    return this.db.tenant(actor.companyId, async (tx) => {
      // Adding a name that was put away brings it back, with its history.
      const same = await this.named(tx, name, flow);
      if (same && !same.archivedAt) throw conflict('DUPLICATE_CATEGORY', 'This category already exists');
      const row = same
        ? await tx.customCategory.update({ where: { id: same.id }, data: { name, archivedAt: null } })
        : await tx.customCategory.create({ data: { name, flow, companyId: actor.companyId } });
      await audit(tx, actor, client, { action: 'categories.create', entityType: 'expense_category', entityId: row.id, after: { name } });
      return { id: row.id, name: row.name };
    });
  }

  rename(actor: Actor, id: string, { name }: CategoryDto, client: Client) {
    this.allow(actor, 'update');
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = await this.find(tx, id);
      const same = await this.named(tx, name, before.flow);
      if (same && same.id !== id) throw conflict('DUPLICATE_CATEGORY', 'This category already exists');
      await tx.customCategory.update({ where: { id }, data: { name } });
      await audit(tx, actor, client, { action: 'categories.update', entityType: 'expense_category', entityId: id, before: { name: before.name }, after: { name } });
      return { id, name };
    });
  }

  /** A category with expenses is put away, so the history stays; an unused one is deleted. */
  async remove(actor: Actor, id: string, client: Client): Promise<void> {
    this.allow(actor, 'delete');
    await this.db.tenant(actor.companyId, async (tx) => {
      const before = await this.find(tx, id);
      if (before.base === 'LABOUR') throw badRequest('INVALID_REFERENCE', 'This category is always there');
      const used = { where: { customCategoryId: id } };
      // The category of a kind also holds the expenses entered by that kind.
      if (before.base !== 'OTHER' || (await tx.expense.count(used)) || (await tx.payment.count(used))) await tx.customCategory.update({ where: { id }, data: { archivedAt: new Date() } });
      else await tx.customCategory.delete({ where: { id } });
      await audit(tx, actor, client, { action: 'categories.remove', entityType: 'expense_category', entityId: id, before: { name: before.name } });
    });
  }

  private named(tx: Tx, name: string, flow: CategoryFlow) {
    return tx.customCategory.findFirst({ where: { flow, name: { equals: name, mode: 'insensitive' } } });
  }

  private async find(tx: Tx, id: string) {
    const row = await tx.customCategory.findUnique({ where: { id } });
    if (!row) throw notFound();
    return row;
  }

  /** The list is shared by the company: whoever handles expenses anywhere may use it the same way. */
  private allow(actor: Actor, action: 'view' | 'create' | 'update' | 'delete'): void {
    const scope = actor.access.projectScope(`expenses.${action}`);
    if (!scope.all && !scope.ids?.length) throw forbidden();
  }
}

@ApiTags('money')
@ApiBearerAuth()
@Controller('expense-categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  /** Signed-in is enough to call; the service checks the caller's rights on any project. */
  @Authenticated() @Get()
  list(@CurrentActor() a: Actor) { return this.categories.list(a); }

  @Authenticated() @Post()
  create(@CurrentActor() a: Actor, @Body() dto: NewCategoryDto, @ClientInfo() c: Client) { return this.categories.create(a, dto, c); }

  @Authenticated() @Post(':id/suppliers')
  addProvider(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProviderDto, @ClientInfo() c: Client) { return this.categories.addProvider(a, id, dto, c); }

  @Authenticated() @Delete(':id/suppliers/:supplierId') @HttpCode(204)
  removeProvider(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('supplierId', ParseUUIDPipe) s: string, @ClientInfo() c: Client) { return this.categories.removeProvider(a, id, s, c); }

  @Authenticated() @Patch(':id')
  rename(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CategoryDto, @ClientInfo() c: Client) { return this.categories.rename(a, id, dto, c); }

  @Authenticated() @Delete(':id') @HttpCode(204)
  remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.categories.remove(a, id, c); }
}
