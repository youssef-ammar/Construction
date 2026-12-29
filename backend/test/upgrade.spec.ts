import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';

/** A database that already holds money records keeps every figure when the ledger arrives. */
it('converts existing money into the single record', async () => {
  const url = `${process.env.TEST_OWNER_URL!}_upgrade`;
  const env = { ...process.env, DATABASE_URL: url, MIGRATION_DATABASE_URL: url };
  const dir = mkdtempSync(join(tmpdir(), 'erp-upgrade-'));
  const migrate = () =>
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', join(dir, 'schema.prisma')], { env, stdio: 'pipe' });
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    cpSync('prisma/schema.prisma', join(dir, 'schema.prisma'));
    const all = readdirSync('prisma/migrations').sort();
    for (const name of all.filter((n) => n < '0010')) cpSync(join('prisma/migrations', name), join(dir, 'migrations', name), { recursive: true });
    migrate();
    const c = '00000000-0000-0000-0000-000000000001';
    const u = '00000000-0000-0000-0000-000000000002';
    const p = '00000000-0000-0000-0000-000000000003';
    const e = '00000000-0000-0000-0000-000000000004';
    for (const sql of [
      `INSERT INTO companies (id, name, updated_at) VALUES ('${c}', 'Old', now())`,
      `INSERT INTO users (id, company_id, email, password_hash, first_name, last_name, updated_at) VALUES ('${u}', '${c}', 'a@old.test', 'x', 'A', 'B', now())`,
      `INSERT INTO projects (id, company_id, reference, name, currency, updated_at) VALUES ('${p}', '${c}', 'R', 'P', 'TND', now())`,
      `INSERT INTO employees (id, company_id, reference, first_name, last_name, updated_at) VALUES ('${e}', '${c}', 'E', 'W', 'W', now())`,
      `INSERT INTO expenses (company_id, project_id, date, amount, category, created_by_id, updated_at) VALUES ('${c}', '${p}', '2026-01-01', 100, 'OTHER', '${u}', now())`,
      `INSERT INTO expenses (company_id, project_id, date, amount, category, created_by_id, updated_at, voided_at) VALUES ('${c}', '${p}', '2026-01-01', 999, 'OTHER', '${u}', now(), now())`,
      // Cancelled, so no money moves: only the names matter here.
      ...[' Cement co ', 'CEMENT CO', ''].map((payee) => `INSERT INTO expenses (company_id, project_id, date, amount, category, payee, created_by_id, updated_at, voided_at) VALUES ('${c}', '${p}', '2026-01-01', 1, 'MATERIALS', '${payee}', '${u}', now(), now())`),
      `INSERT INTO client_payments (company_id, project_id, date, amount, created_by_id) VALUES ('${c}', '${p}', '2026-01-02', 500, '${u}')`,
      `INSERT INTO wage_payments (company_id, employee_id, date, amount, created_by_id) VALUES ('${c}', '${e}', '2026-01-03', 60, '${u}')`,
      `INSERT INTO money_dues (company_id, direction, kind, party, amount, due_date, settled_on, settled_at, created_by_id) VALUES ('${c}', 'PAY', 'TRAITE', 'S', 70, '2026-01-04', '2026-01-04', now(), '${u}')`,
      `INSERT INTO money_dues (company_id, direction, kind, party, amount, due_date, created_by_id) VALUES ('${c}', 'PAY', 'CHEQUE', 'S', 80, '2026-02-04', '${u}')`,
    ]) await db.$executeRawUnsafe(sql);

    for (const name of all.filter((n) => n >= '0010')) cpSync(join('prisma/migrations', name), join(dir, 'migrations', name), { recursive: true });
    migrate();
    const rows = await db.$queryRawUnsafe<{ direction: string; total: string; n: number }[]>(
      'SELECT direction::text, sum(amount)::text AS total, count(*)::int AS n FROM payments GROUP BY direction ORDER BY direction::text',
    );
    expect(rows).toEqual([{ direction: 'IN', total: '500.000', n: 1 }, { direction: 'OUT', total: '230.000', n: 3 }]);
    // Names typed on purchases became one supplier, whatever the capitals and spaces.
    const suppliers = await db.supplier.findMany({ include: { expenses: true } });
    expect(suppliers.map((s) => [s.kind, s.name.toLowerCase(), s.expenses.length])).toEqual([['MATERIALS', 'cement co', 2]]);
  } finally {
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }
});
