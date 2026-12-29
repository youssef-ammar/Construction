import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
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

/** The category of an expense, which may be one that was put away only if the expense already had it. */
export async function categoryFor(tx: Tx, id: string, current?: string | null) {
  const row = await tx.customCategory.findUnique({ where: { id } });
  if (!row || (row.archivedAt && row.id !== current)) throw badRequest('INVALID_REFERENCE', 'Choose a category from the list');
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
      const rows = await tx.customCategory.findMany({ orderBy: { name: 'asc' } });
      const expenses = await tx.expense.findMany({
        where: { voidedAt: null, customCategoryId: { not: null }, OR: [{ projectId: { in: projects } }, ...(actor.access.can('expenses.view') ? [{ projectId: null }] : [])] },
        select: { customCategoryId: true, amount: true, date: true },
      });
      return {
        currency,
        items: rows.map((c) => {
          const own = expenses.filter((e) => e.customCategoryId === c.id);
          return {
            id: c.id, name: c.name, archived: !!c.archivedAt,
            month: sum(own.filter((e) => toDay(e.date)!.startsWith(month)).map((e) => e.amount)).toFixed(3),
            total: sum(own.map((e) => e.amount)).toFixed(3),
          };
        }),
      };
    });
  }

  create(actor: Actor, { name }: CategoryDto, client: Client) {
    this.allow(actor, 'create');
    return this.db.tenant(actor.companyId, async (tx) => {
      // Adding a name that was put away brings it back, with its history.
      const same = await this.named(tx, name);
      if (same && !same.archivedAt) throw conflict('DUPLICATE_CATEGORY', 'This category already exists');
      const row = same
        ? await tx.customCategory.update({ where: { id: same.id }, data: { name, archivedAt: null } })
        : await tx.customCategory.create({ data: { name, companyId: actor.companyId } });
      await audit(tx, actor, client, { action: 'categories.create', entityType: 'expense_category', entityId: row.id, after: { name } });
      return { id: row.id, name: row.name };
    });
  }

  rename(actor: Actor, id: string, { name }: CategoryDto, client: Client) {
    this.allow(actor, 'update');
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = await this.find(tx, id);
      const same = await this.named(tx, name);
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
      if (await tx.expense.count({ where: { customCategoryId: id } })) await tx.customCategory.update({ where: { id }, data: { archivedAt: new Date() } });
      else await tx.customCategory.delete({ where: { id } });
      await audit(tx, actor, client, { action: 'categories.remove', entityType: 'expense_category', entityId: id, before: { name: before.name } });
    });
  }

  private named(tx: Tx, name: string) {
    return tx.customCategory.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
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
  create(@CurrentActor() a: Actor, @Body() dto: CategoryDto, @ClientInfo() c: Client) { return this.categories.create(a, dto, c); }

  @Authenticated() @Patch(':id')
  rename(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CategoryDto, @ClientInfo() c: Client) { return this.categories.rename(a, id, dto, c); }

  @Authenticated() @Delete(':id') @HttpCode(204)
  remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.categories.remove(a, id, c); }
}
