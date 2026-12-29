import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

process.env['E2E_STORAGE'] ??= join(tmpdir(), 'erp-e2e-storage');

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 90_000,
  // Uses the installed Google Chrome; no browser download.
  use: {
    baseURL: 'http://localhost:4300', channel: 'chrome', locale: 'en-US', colorScheme: 'light', screenshot: 'only-on-failure',
    // The tests look for English labels; the app's default is French.
    storageState: { cookies: [], origins: [{ origin: 'http://localhost:4300', localStorage: [{ name: 'erp.language', value: 'en' }] }] },
  },
  webServer: [
    {
      command: 'node scripts/postgres.mjs -- bash scripts/e2e-api.sh',
      cwd: '../backend',
      url: 'http://localhost:3000/api/v1/health',
      timeout: 180_000,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    },
    { command: 'npx ng serve', url: 'http://localhost:4300', timeout: 180_000 },
  ],
});
