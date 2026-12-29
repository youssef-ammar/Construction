import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Type } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { RULE } from '../src/access/decorators';
import { createApp } from '../src/app';
import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/common/config';
import { applyGrants } from '../src/common/database/grants';
import { hashPassword } from '../src/modules/auth/passwords';
import { syncSystemRoles } from '../src/modules/platform/provisioning';

process.env.AUTH_RATE_LIMIT = '1000';
process.env.LOG_LEVEL = 'silent';

const PASSWORD = 'Correct-horse-1';
const ownerUrl = process.env.TEST_OWNER_URL!;
const appUrl = ownerUrl.replace('postgres:postgres@', 'erp_app:erp_app@');
const storageDir = mkdtempSync(join(tmpdir(), 'erp-storage-'));

let app: NestExpressApplication;
let owner: PrismaClient;
const roles: Record<string, Record<string, string>> = {};
const ids: Record<string, string> = {};

const http = () => request(app.getHttpServer());
const api = (token: string) => ({
  get: (url: string) => http().get(`/api/v1${url}`).auth(token, { type: 'bearer' }),
  post: (url: string, body?: object) => http().post(`/api/v1${url}`).auth(token, { type: 'bearer' }).send(body),
  patch: (url: string, body: object) => http().patch(`/api/v1${url}`).auth(token, { type: 'bearer' }).send(body),
  put: (url: string, body: object) => http().put(`/api/v1${url}`).auth(token, { type: 'bearer' }).send(body),
  delete: (url: string) => http().delete(`/api/v1${url}`).auth(token, { type: 'bearer' }),
});
const login = (email: string, password = PASSWORD) => http().post('/api/v1/auth/login').send({ email, password });
const token = async (email: string): Promise<string> => (await login(email).expect(200)).body.accessToken;
const cookieOf = (res: request.Response): string => String(res.headers['set-cookie']).split(';')[0]!;
const refresh = (cookie: string) => http().post('/api/v1/auth/refresh').set('Cookie', cookie).set('X-Requested-With', 'erp');

async function addUser(company: string, email: string, companyRole?: string): Promise<string> {
  const user = await owner.user.create({
    data: { companyId: ids[company]!, email, firstName: email.split('@')[0]!, lastName: 'Test', passwordHash: await hashPassword(PASSWORD) },
  });
  if (companyRole) await owner.userRole.create({ data: { companyId: ids[company]!, userId: user.id, roleId: roles[company]![companyRole]! } });
  return user.id;
}

beforeAll(async () => {
  const env = { ...process.env, DATABASE_URL: appUrl, MIGRATION_DATABASE_URL: ownerUrl };
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], { env, stdio: 'pipe' });
  await applyGrants(ownerUrl, appUrl);
  owner = new PrismaClient({ datasourceUrl: ownerUrl });

  for (const name of ['acme', 'globex']) {
    ids[name] = (await owner.company.create({ data: { name, currency: 'TND' } })).id;
    roles[name] = Object.fromEntries(await owner.$transaction((tx) => syncSystemRoles(tx, ids[name]!), { timeout: 60_000 }));
  }
  ids.owner = await addUser('acme', 'owner@acme.test', 'company_owner');
  ids.gm = await addUser('acme', 'gm@acme.test', 'general_manager');
  ids.accountant = await addUser('acme', 'accountant@acme.test', 'accountant');
  ids.pm = await addUser('acme', 'pm@acme.test');
  ids.worker = await addUser('acme', 'worker@acme.test');
  ids.spare = await addUser('acme', 'spare@acme.test');
  ids.rival = await addUser('globex', 'owner@globex.test', 'company_owner');

  app = await createApp(
    loadConfig({
      DATABASE_URL: appUrl, JWT_SECRET: 'test-secret-test-secret-test-secret', STORAGE_DIR: storageDir,
    } as NodeJS.ProcessEnv),
  );
  await app.init();

  const boss = api(await token('owner@acme.test'));
  for (const [key, reference] of [['projectA', 'A-1'], ['projectB', 'B-1']]) {
    const res = await boss.post('/projects', { reference, name: `Project ${reference}`, contractValue: '1000000.10', initialBudget: '750000' }).expect(201);
    ids[key!] = res.body.id;
  }
  await boss.post(`/projects/${ids.projectA}/members`, { userId: ids.pm, roleId: roles.acme!.project_manager }).expect(204);
  await boss.post(`/projects/${ids.projectA}/members`, { userId: ids.worker, roleId: roles.acme!.worker }).expect(204);
});

afterAll(async () => {
  await app?.close();
  await owner?.$disconnect();
  rmSync(storageDir, { recursive: true, force: true });
});


describe('deny by default', () => {
  it('declares an access rule on every route', () => {
    const module = AppModule.register(loadConfig({ DATABASE_URL: appUrl, JWT_SECRET: 'x'.repeat(32) } as NodeJS.ProcessEnv));
    const controllers: Type[] = module.controllers ?? [];
    const routes = controllers.flatMap((controller) =>
      Object.getOwnPropertyNames(controller.prototype)
        .map((name) => ({ label: `${controller.name}.${name}`, handler: controller.prototype[name] as object }))
        .filter((r) => !r.label.endsWith('.constructor') && Reflect.hasMetadata(METHOD_METADATA, r.handler)),
    );
    expect(routes.length).toBeGreaterThan(40);
    expect(routes.filter((r) => !Reflect.getMetadata(RULE, r.handler)).map((r) => r.label)).toEqual([]);
  });

  it('rejects anonymous and forged tokens', async () => {
    await http().get('/api/v1/users').expect(401);
    await api('not.a.token').get('/users').expect(401);
  });
});

describe('tenant isolation', () => {
  it('hides another company\'s records', async () => {
    const rival = api(await token('owner@globex.test'));
    await rival.get(`/users/${ids.pm}`).expect(404);
    await rival.get(`/projects/${ids.projectA}`).expect(404);
    await rival.patch(`/projects/${ids.projectA}`, { name: 'Hijacked' }).expect(404);
    expect((await rival.get('/projects').expect(200)).body.total).toBe(0);
    expect((await rival.get('/users').expect(200)).body.total).toBe(1);
  });

  it('cannot assign another company\'s role or user', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.put(`/users/${ids.spare}/roles`, { roleIds: [roles.globex!.accountant] }).expect(400);
    await boss.post(`/projects/${ids.projectA}/members`, { userId: ids.rival, roleId: roles.acme!.worker }).expect(400);
  });

  it('is enforced by the database itself', async () => {
    const raw = new PrismaClient({ datasourceUrl: appUrl });
    expect(await raw.user.count()).toBe(0); // no tenant context: nothing visible
    await raw.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.company_id', ${ids.globex}, true)`;
      expect(await tx.project.count()).toBe(0);
      await expect(
        tx.department.create({ data: { companyId: ids.acme!, name: 'Intruder' } }),
      ).rejects.toThrow(/row-level security/);
    });
    await raw.$disconnect();
  });

  it('keeps audit history immutable', async () => {
    await expect(owner.auditLog.deleteMany()).rejects.toThrow(/append-only/);
    await expect(owner.securityEvent.updateMany({ data: { type: 'x' } })).rejects.toThrow(/append-only/);
  });
});

describe('project access', () => {
  it('shows a project manager only assigned projects', async () => {
    const pm = api(await token('pm@acme.test'));
    const list = await pm.get('/projects').expect(200);
    expect(list.body.items.map((p: { reference: string }) => p.reference)).toEqual(['A-1']);
    await pm.get(`/projects/${ids.projectB}`).expect(404);
    await pm.patch(`/projects/${ids.projectB}`, { name: 'Nope' }).expect(404);
    await pm.get(`/projects/${ids.projectB}/members`).expect(404);
  });

  it('omits money fields without view_financials', async () => {
    const worker = api(await token('worker@acme.test'));
    const project = (await worker.get(`/projects/${ids.projectA}`).expect(200)).body;
    expect(project).not.toHaveProperty('contractValue');
    expect(project).not.toHaveProperty('initialBudget');
    await worker.patch(`/projects/${ids.projectA}`, { name: 'Nope' }).expect(403);
    const pm = api(await token('pm@acme.test'));
    expect((await pm.get(`/projects/${ids.projectA}`)).body.contractValue).toBe('1000000.100');
  });

  it('lets a project manager staff only their project, within their own rights', async () => {
    const pm = api(await token('pm@acme.test'));
    await pm.post(`/projects/${ids.projectA}/members`, { userId: ids.spare, roleId: roles.acme!.site_supervisor }).expect(204);
    await pm.post(`/projects/${ids.projectB}/members`, { userId: ids.spare, roleId: roles.acme!.worker }).expect(404);
    await pm.post(`/projects/${ids.projectA}/members`, { userId: ids.spare, roleId: roles.acme!.accountant }).expect(400);
    await pm.get('/users').expect(403);
  });

  it('applies a per-project DENY override', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.put(`/users/${ids.gm}/overrides`, { overrides: [{ permission: 'projects.view', effect: 'DENY', projectId: ids.projectB }] }).expect(204);
    const gm = api(await token('gm@acme.test'));
    expect((await gm.get('/projects')).body.total).toBe(1);
    await gm.get(`/projects/${ids.projectB}`).expect(404);
  });

  it('follows the status transition model', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.patch(`/projects/${ids.projectB}`, { status: 'COMPLETED' }).expect(409);
    await boss.patch(`/projects/${ids.projectB}`, { status: 'PENDING_APPROVAL' }).expect(200);
    await boss.patch(`/projects/${ids.projectB}`, { status: 'ACTIVE' }).expect(200);
  });
});

describe('privilege escalation', () => {
  it('stops a lower user from managing a higher one', async () => {
    const gm = api(await token('gm@acme.test'));
    await gm.post(`/users/${ids.owner}/deactivate`).expect(403);
    await gm.post(`/users/${ids.owner}/password-link`).expect(403);
    await gm.put(`/users/${ids.spare}/roles`, { roleIds: [roles.acme!.company_owner] }).expect(403);
    await gm.post('/users', { email: 'x@acme.test', firstName: 'X', lastName: 'Y', roleIds: [roles.acme!.company_owner] }).expect(403);
    await gm.post('/roles', { name: 'Backdoor', scope: 'COMPANY', permissions: ['permissions.manage'] }).expect(403);
  });

  it('forbids changing your own access', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.put(`/users/${ids.owner}/roles`, { roleIds: [] }).expect(403);
    await boss.post(`/users/${ids.owner}/deactivate`).expect(403);
  });

  it('keeps system roles read-only and project roles free of admin rights', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.patch(`/roles/${roles.acme!.worker}`, { permissions: [] }).expect(409);
    await boss.post('/roles', { name: 'Bad', scope: 'PROJECT', permissions: ['users.manage'] }).expect(400);
    const custom = await boss.post('/roles', { name: 'Surveyor', scope: 'PROJECT', permissions: ['projects.view'] }).expect(201);
    await boss.delete(`/roles/${custom.body.id}`).expect(204);
  });

  it('restricts platform administration', async () => {
    await api(await token('owner@acme.test')).get('/platform/companies').expect(403);
  });
});

describe('users and sessions', () => {
  it('invites a user who sets a password with a single-use link', async () => {
    const boss = api(await token('owner@acme.test'));
    const created = await boss.post('/users', { email: ' New@Acme.test ', firstName: 'New', lastName: 'User', roleIds: [roles.acme!.accountant] }).expect(201);
    expect(created.body).not.toHaveProperty('passwordHash');
    const mail = JSON.parse(readFileSync(join(storageDir, 'outbox.log'), 'utf8').trim().split('\n').pop()!);
    const link = /#token=([\w-]+)/.exec(mail.text)![1];
    await http().post('/api/v1/auth/reset-password').send({ token: link, password: 'short' }).expect(400);
    await http().post('/api/v1/auth/reset-password').send({ token: link, password: PASSWORD }).expect(204);
    await http().post('/api/v1/auth/reset-password').send({ token: link, password: PASSWORD }).expect(400);
    await login('new@acme.test').expect(200);
  });

  it('rotates refresh tokens and ends the session on reuse', async () => {
    const first = cookieOf(await login('accountant@acme.test').expect(200));
    await http().post('/api/v1/auth/refresh').set('Cookie', first).expect(403); // missing CSRF header
    const rotated = await refresh(first).expect(200);
    const second = cookieOf(rotated);
    expect(second).not.toBe(first);
    await refresh(first).expect(401);
    await refresh(second).expect(401);
    await api(rotated.body.accessToken).get('/auth/me').expect(401);
  });

  it('cuts off a deactivated user immediately', async () => {
    const session = await token('worker@acme.test');
    const boss = api(await token('owner@acme.test'));
    await boss.post(`/users/${ids.worker}/deactivate`).expect(200);
    await api(session).get('/auth/me').expect(401);
    await login('worker@acme.test').expect(401);
    await boss.post(`/users/${ids.worker}/activate`).expect(200);
  });

  it('locks an account after repeated failures without revealing it', async () => {
    for (let i = 0; i < 5; i++) await login('spare@acme.test', 'wrong-password-1').expect(401);
    const locked = await login('spare@acme.test').expect(401);
    expect(locked.body.code).toBe('INVALID_CREDENTIALS');
    const events = await api(await token('owner@acme.test')).get('/security-events?search=spare').expect(200);
    expect(events.body.items.map((e: { type: string }) => e.type)).toContain('ACCOUNT_LOCKED');
  });

  it('answers forgot-password the same for unknown addresses', async () => {
    await http().post('/api/v1/auth/forgot-password').send({ email: 'nobody@nowhere.test' }).expect(204);
  });
});

describe('company, files and audit', () => {
  it('validates input and records changes', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.patch('/company', { timezone: 'Mars/Olympus' }).expect(400);
    await boss.patch('/company', { status: 'SUSPENDED' }).expect(400);
    await boss.patch('/company', { name: 'Acme Build' }).expect(200);
    const logs = await boss.get('/audit-logs?entityType=company').expect(200);
    expect(logs.body.items[0]).toMatchObject({ action: 'company.update', actorName: 'owner Test' });
  });

  it('rejects null for required fields', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.patch('/company', { name: null }).expect(400);
    await boss.patch(`/projects/${ids.projectA}`, { name: null }).expect(400);
  });

  it('does not leak project money through the audit log', async () => {
    const boss = api(await token('owner@acme.test'));
    const role = await boss.post('/roles', { name: 'Auditor', scope: 'COMPANY', permissions: ['audit.view'] }).expect(201);
    await addUser('acme', 'auditor@acme.test');
    const auditor = await owner.user.findUniqueOrThrow({ where: { email: 'auditor@acme.test' } });
    await boss.put(`/users/${auditor.id}/roles`, { roleIds: [role.body.id] }).expect(200);
    const logs = await api(await token('auditor@acme.test')).get('/audit-logs?entityType=project&pageSize=100').expect(200);
    expect(logs.body.total).toBeGreaterThan(0);
    expect(JSON.stringify(logs.body)).not.toMatch(/contractValue|initialBudget|1000000/);
  });

  it('keeps at least one owner', async () => {
    const boss = api(await token('owner@acme.test'));
    const second = await addUser('acme', 'second@acme.test', 'company_owner');
    await boss.put(`/users/${second}/overrides`, { overrides: [{ permission: 'users.view', effect: 'DENY' }] }).expect(409);
    await boss.post(`/users/${second}/deactivate`).expect(200);
    const other = api(await token('gm@acme.test'));
    await other.post(`/users/${ids.owner}/deactivate`).expect(403);
  });

  it('accepts images by content only', async () => {
    const session = await token('owner@acme.test');
    const upload = (bytes: Buffer) => http().put('/api/v1/company/logo').auth(session, { type: 'bearer' }).attach('file', bytes, 'logo.png');
    await upload(Buffer.from('<script>alert(1)</script>')).expect(400);
    await upload(Buffer.from('89504e470d0a1a0a00000000', 'hex')).expect(204);
    await api(session).get('/company/logo').expect(200).expect('content-type', /image\/png/);
  });
});

describe('account self-service', () => {
  it('changes the password and ends other sessions', async () => {
    await addUser('acme', 'self@acme.test');
    const other = await token('self@acme.test');
    const mine = await token('self@acme.test');
    await api(mine).post('/auth/change-password', { currentPassword: 'wrong', newPassword: 'Another-horse-2' }).expect(400);
    await api(mine).post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Another-horse-2' }).expect(204);
    await api(mine).get('/auth/me').expect(200);
    await api(other).get('/auth/me').expect(401);
    await login('self@acme.test').expect(401);
    await login('self@acme.test', 'Another-horse-2').expect(200);
  });

  it('lists and revokes only its own sessions, and logs out', async () => {
    await addUser('acme', 'multi@acme.test');
    const first = await login('multi@acme.test').expect(200);
    const second = await token('multi@acme.test');
    const sessions = (await api(second).get('/auth/sessions').expect(200)).body as { id: string; current: boolean }[];
    const old = sessions.find((s) => !s.current)!;
    await api(await token('owner@acme.test')).delete(`/auth/sessions/${old.id}`).expect(404);
    await api(second).delete(`/auth/sessions/${old.id}`).expect(204);
    await api(first.body.accessToken).get('/auth/me').expect(401);

    const third = await login('multi@acme.test').expect(200);
    await http().post('/api/v1/auth/logout').set('Cookie', cookieOf(third)).set('X-Requested-With', 'erp').expect(204);
    await refresh(cookieOf(third)).expect(401);
    const history = await api(second).get('/auth/login-history').expect(200);
    expect(history.body.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['LOGIN_SUCCESS', 'LOGOUT', 'SESSION_REVOKED']));
  });

  it('stores an avatar', async () => {
    const session = await token('pm@acme.test');
    await api(session).get('/auth/me/avatar').expect(404);
    await http().put('/api/v1/auth/me/avatar').auth(session, { type: 'bearer' })
      .attach('file', Buffer.from('ffd8ffe000104a464946', 'hex'), 'a.jpg').expect(204);
    await api(session).get('/auth/me/avatar').expect(200).expect('content-type', /image\/jpeg/);
  });
});

describe('departments, projects and tenants', () => {
  it('manages departments and protects those in use', async () => {
    const boss = api(await token('owner@acme.test'));
    const dept = await boss.post('/departments', { name: 'Civil works' }).expect(201);
    await boss.post('/departments', { name: 'Civil works' }).expect(409);
    await boss.patch(`/departments/${dept.body.id}`, { name: 'Civil' }).expect(204);
    await boss.patch(`/users/${ids.spare}`, { departmentId: dept.body.id }).expect(200);
    await boss.delete(`/departments/${dept.body.id}`).expect(409);
    await boss.patch(`/users/${ids.spare}`, { departmentId: null }).expect(200);
    await boss.delete(`/departments/${dept.body.id}`).expect(204);
  });

  it('archives and restores a project', async () => {
    const boss = api(await token('owner@acme.test'));
    await boss.post(`/projects/${ids.projectA}/archive`).expect(200);
    await boss.patch(`/projects/${ids.projectA}`, { name: 'Edited' }).expect(409);
    expect((await boss.get('/projects?archived=true')).body.total).toBe(1);
    await boss.post(`/projects/${ids.projectA}/restore`).expect(200);
  });

  it('creates a tenant and suspending it cuts its users off', async () => {
    await owner.user.update({ where: { id: ids.owner }, data: { isPlatformAdmin: true } });
    const platform = api(await token('owner@acme.test'));
    const created = await platform
      .post('/platform/companies', { name: 'Initech', currency: 'EUR', ownerEmail: 'boss@initech.test', ownerFirstName: 'Bill', ownerLastName: 'L' })
      .expect(201);
    const rival = await token('owner@globex.test');
    await platform.post(`/platform/companies/${ids.globex}/suspend`).expect(204);
    await api(rival).get('/auth/me').expect(401);
    await login('owner@globex.test').expect(401);
    await platform.post(`/platform/companies/${ids.globex}/activate`).expect(204);
    await login('owner@globex.test').expect(200);
    const list = await platform.get('/platform/companies').expect(200);
    expect(list.body.map((c: { id: string }) => c.id)).toContain(created.body.id);
  });
});
