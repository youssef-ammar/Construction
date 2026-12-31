import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../../src/app';
import { loadConfig } from '../../src/common/config';
import { applyGrants } from '../../src/common/database/grants';
import { hashPassword } from '../../src/modules/auth/passwords';
import { syncSystemRoles } from '../../src/modules/platform/provisioning';

export const PASSWORD = 'Correct-horse-1';

export async function startHarness() {
  process.env.AUTH_RATE_LIMIT = '1000';
  process.env.LOG_LEVEL = 'silent';
  const ownerUrl = process.env.TEST_OWNER_URL!;
  const appUrl = ownerUrl.replace('postgres:postgres@', 'erp_app:erp_app@');
  const storageDir = mkdtempSync(join(tmpdir(), 'erp-storage-'));
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: appUrl, MIGRATION_DATABASE_URL: ownerUrl }, stdio: 'pipe' });
  await applyGrants(ownerUrl, appUrl);
  const owner = new PrismaClient({ datasourceUrl: ownerUrl });
  const app: NestExpressApplication = await createApp(
    loadConfig({ DATABASE_URL: appUrl, JWT_SECRET: 'test-secret-test-secret-test-secret', STORAGE_DIR: storageDir } as NodeJS.ProcessEnv),
  );
  await app.init();
  const http = () => request(app.getHttpServer());

  return {
    owner,
    app,
    http,
    async company(name: string) {
      const { id } = await owner.company.create({ data: { name, currency: 'TND' } });
      const roles = Object.fromEntries(await owner.$transaction((tx) => syncSystemRoles(tx, id), { timeout: 60_000 }));
      return {
        id,
        roles,
        async user(email: string, companyRole?: string): Promise<string> {
          const user = await owner.user.create({
            data: { companyId: id, email, firstName: email.split('@')[0]!, lastName: 'Test', passwordHash: await hashPassword(PASSWORD) },
          });
          if (companyRole) await owner.userRole.create({ data: { companyId: id, userId: user.id, roleId: roles[companyRole]! } });
          return user.id;
        },
      };
    },
    async login(email: string) {
      const res = await http().post('/api/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
      const token = res.body.accessToken as string;
      const call = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', url: string, body?: object) =>
        http()[method](`/api/v1${url}`).auth(token, { type: 'bearer' }).send(body);
      return {
        token,
        get: (url: string) => call('get', url),
        post: (url: string, body?: object) => call('post', url, body),
        patch: (url: string, body: object) => call('patch', url, body),
        put: (url: string, body: object) => call('put', url, body),
        delete: (url: string) => call('delete', url),
      };
    },
    async stop() {
      await app.close();
      await owner.$disconnect();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
}
