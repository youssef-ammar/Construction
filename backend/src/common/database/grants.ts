import { PrismaClient } from '@prisma/client';

/** Creates the restricted runtime role (subject to row-level security) and grants it table access. */
export async function applyGrants(ownerUrl: string, appUrl: string): Promise<void> {
  const url = new URL(appUrl);
  const role = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error('Invalid application role name');
  if (role === new URL(ownerUrl).username) {
    throw new Error('DATABASE_URL must not use the owner role: row-level security would be bypassed');
  }
  const literal = `'${password.replace(/'/g, "''")}'`;
  const db = new PrismaClient({ datasourceUrl: ownerUrl });
  try {
    const exists = await db.$queryRaw<unknown[]>`SELECT 1 FROM pg_roles WHERE rolname = ${role}`;
    for (const sql of [
      // Managed PostgreSQL gives no superuser, and only a superuser may name SUPERUSER in ALTER ROLE.
      exists.length
        ? `ALTER ROLE ${role} LOGIN PASSWORD ${literal}`
        : `CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${literal}`,
      `GRANT USAGE ON SCHEMA public TO ${role}`,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
      `REVOKE UPDATE, DELETE ON audit_logs, security_events FROM ${role}`,
      // Money records are cancelled, never removed.
      `REVOKE DELETE ON expenses, client_invoices, payments, money_dues, cash_balances, work_items, recurring_expenses FROM ${role}`,
      // Replaced by payments; kept as they were.
      `REVOKE INSERT, UPDATE, DELETE ON client_payments, wage_payments FROM ${role}`,
      `REVOKE ALL ON _prisma_migrations FROM ${role}`,
    ]) {
      await db.$executeRawUnsafe(sql);
    }
    const unsafe = await db.$queryRaw<unknown[]>`SELECT 1 FROM pg_roles WHERE rolname = ${role} AND (rolsuper OR rolbypassrls)`;
    if (unsafe.length) throw new Error(`Role ${role} can bypass row-level security`);
  } finally {
    await db.$disconnect();
  }
}
