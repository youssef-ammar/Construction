import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import { IsString, IsUUID, MaxLength } from 'class-validator';
import { RequirePermission } from '../../access/decorators';
import { Database, Tx } from '../../common/database/database';
import { PageQuery, paging } from '../../common/pagination';
import { Actor, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';

export class AuditQuery extends PageQuery {
  @Optional() @IsString() @MaxLength(50) entityType?: string;
  @Optional() @IsUUID() actorId?: string;
}

const MONEY_FIELDS = ['contractValue', 'initialBudget', 'amount'];

/** Field-level rule: audit.view alone does not reveal project money. */
function redact(value: Prisma.JsonValue): Prisma.JsonValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !MONEY_FIELDS.includes(key))) as Prisma.JsonObject;
}

async function names(tx: Tx, ids: (string | null)[]): Promise<Map<string, string>> {
  const users = await tx.user.findMany({ where: { id: { in: ids.filter((i): i is string => !!i) } } });
  return new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`]));
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller()
export class AuditController {
  constructor(private readonly db: Database) {}

  @RequirePermission('audit.view') @Get('audit-logs')
  logs(@CurrentActor() actor: Actor, @Query() q: AuditQuery) {
    const where: Prisma.AuditLogWhereInput = {
      entityType: q.entityType,
      actorId: q.actorId,
      action: q.search ? { contains: q.search, mode: 'insensitive' } : undefined,
    };
    return this.db.tenant(actor.companyId, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, ...paging(q) }),
        tx.auditLog.count({ where }),
      ]);
      const who = await names(tx, rows.map((r) => r.actorId));
      const money = actor.access.holdsEverywhere('projects.view_financials');
      const visible = money ? rows : rows.map((r) => ({ ...r, before: redact(r.before), after: redact(r.after) }));
      return { items: visible.map((r) => ({ ...r, actorName: r.actorId ? who.get(r.actorId) ?? null : null })), total, page: q.page, pageSize: q.pageSize };
    });
  }

  @RequirePermission('audit.view') @Get('security-events')
  security(@CurrentActor() actor: Actor, @Query() q: PageQuery) {
    const where: Prisma.SecurityEventWhereInput = q.search ? { email: { contains: q.search, mode: 'insensitive' } } : {};
    return this.db.tenant(actor.companyId, async (tx) => {
      const [rows, total] = await Promise.all([
        tx.securityEvent.findMany({ where, orderBy: { createdAt: 'desc' }, ...paging(q) }),
        tx.securityEvent.count({ where }),
      ]);
      const who = await names(tx, rows.map((r) => r.userId));
      return { items: rows.map((r) => ({ ...r, userName: r.userId ? who.get(r.userId) ?? null : null })), total, page: q.page, pageSize: q.pageSize };
    });
  }
}
