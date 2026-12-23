import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

/*
 * Local PostgreSQL without Docker or root.
 *   node scripts/postgres.mjs                 development server on :5433, data kept in .pgdata
 *   node scripts/postgres.mjs -- <command>    throwaway server, runs the command, then removes it
 */
const command = process.argv.indexOf('--') > -1 ? process.argv.slice(process.argv.indexOf('--') + 1) : null;
const dir = command ? mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'erp-pg-')) : resolve('.pgdata');
const port = command ? 5400 + Math.floor(Math.random() * 500) + 100 : 5433;
const pg = new EmbeddedPostgres({
  databaseDir: dir, port, user: 'postgres', password: 'postgres', persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => undefined,
});
const fresh = !existsSync(join(dir, 'PG_VERSION'));
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase('erp');
const url = `postgresql://postgres:postgres@127.0.0.1:${port}/erp`;

async function shutdown(code) {
  await pg.stop();
  if (command) rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}

if (command) {
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env: { ...process.env, TEST_OWNER_URL: url } });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => shutdown(code ?? 1));
} else {
  console.log(`PostgreSQL ready. MIGRATION_DATABASE_URL=${url}`);
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
}
