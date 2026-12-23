import type { Prisma } from '@prisma/client';
import type { Tx } from './database/database';
import type { Actor, Client } from './request';

/** Write inside the same transaction as the change, so there is no change without its record. */
export async function audit(
  tx: Tx,
  actor: Actor,
  client: Client,
  entry: { action: string; entityType: string; entityId?: string; before?: object; after?: object },
): Promise<void> {
  const json = (v?: object) => (v ? (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue) : undefined);
  await tx.auditLog.create({
    data: {
      companyId: actor.companyId,
      actorId: actor.id,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      before: json(entry.before),
      after: json(entry.after),
      ip: client.ip,
      userAgent: client.userAgent,
    },
  });
}

export async function securityEvent(
  tx: Tx,
  client: Client,
  event: { type: string; companyId?: string; userId?: string; email?: string },
): Promise<void> {
  await tx.securityEvent.create({ data: { ...event, ip: client.ip, userAgent: client.userAgent } });
}
