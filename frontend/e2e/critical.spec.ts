import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Page, expect, test } from '@playwright/test';

const PASSWORD = 'Correct-horse-1';
const shots = process.env['E2E_SHOTS'];
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}

async function createProject(page: Page, reference: string, name: string) {
  await page.getByRole('button', { name: 'New project' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reference').fill(reference);
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Initial budget').fill('250000.50');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
}

test.describe.configure({ mode: 'serial' });

test('owner sets up a project and invites its manager', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await signIn(page, 'owner@e2e.test');
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await createProject(page, 'P-001', 'Harbour Tower');
  await createProject(page, 'P-002', 'Hill School');
  await expect(page.locator('.filters mat-label').first()).toBeVisible();
  await expect(page.getByRole('cell', { name: /250,000\.500/ }).first()).toBeVisible();
  await shot(page, '1-projects');

  await page.getByRole('link', { name: 'Users', exact: true }).click();
  await page.getByRole('button', { name: 'New user' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('First name').fill('Paula');
  await dialog.getByLabel('Last name').fill('Manager');
  await dialog.getByLabel('Email').fill('paula@e2e.test');
  await page.waitForTimeout(400);
  await shot(page, '5-user-dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: /paula@e2e.test/ })).toBeVisible();

  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('link', { name: 'Harbour Tower' }).click();
  await page.getByRole('button', { name: 'Access' }).click();
  await page.getByRole('button', { name: 'Add member' }).click();
  await dialog.getByLabel('User').click();
  await page.getByRole('option', { name: /Paula Manager/ }).click();
  await dialog.getByLabel('Project role').click();
  await page.getByRole('option', { name: 'Project Manager' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('paula@e2e.test')).toBeVisible();

  for (const [link, heading] of [['Roles & permissions', 'Roles & permissions'], ['Company', 'Company settings'], ['Audit log', 'Audit log'], ['Companies', 'Companies']]) {
    await page.getByRole('link', { name: link!, exact: true }).first().click();
    await expect(page.getByRole('heading', { name: heading! })).toBeVisible();
    await expect(page.getByRole('progressbar')).toHaveCount(0);
  }
  await page.getByRole('link', { name: 'Roles & permissions' }).first().click();
  await page.getByRole('button', { name: 'View permissions' }).first().click();
  await page.waitForTimeout(400); // let the dialog animation finish before the screenshot
  await shot(page, '2-role-matrix');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  expect(problems).toEqual([]);
});

test('the invited manager sees only the assigned project', async ({ page }) => {
  const outbox = readFileSync(join(process.env['E2E_STORAGE']!, 'outbox.log'), 'utf8').trim().split('\n');
  const mail = JSON.parse(outbox.findLast((line) => line.includes('paula@e2e.test'))!) as { text: string };
  await page.goto(/http\S+reset-password#token=[\w-]+/.exec(mail.text)![0]);
  await page.getByLabel('New password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toBeVisible();

  await signIn(page, 'paula@e2e.test');
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Harbour Tower' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Hill School' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Users', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New project' })).toHaveCount(0);
  await page.goto('/users');
  await expect(page).toHaveURL(/\/projects$/);
});

test('session survives reload; Arabic, dark mode and a phone layout work', async ({ page }) => {
  await signIn(page, 'owner@e2e.test');
  await page.goto('/projects');
  // Reloading while the session is still being renewed loses the new token, so wait for the page first.
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();

  await page.getByRole('button', { name: 'Language' }).click();
  await page.getByRole('menuitem', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'المشاريع' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'المشاريع' })).toBeVisible();
  await page.getByRole('button', { name: 'تبديل الوضع الداكن' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.getByRole('link', { name: 'Harbour Tower' })).toBeVisible();
  await shot(page, '3-arabic-dark');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'فتح القائمة' })).toBeVisible();
  // The content must get the whole width once the drawer has closed.
  await expect.poll(async () => (await page.locator('mat-sidenav-content main').boundingBox())!.width).toBeGreaterThan(380);
  await shot(page, '4-phone');

  // The choice is saved on the account, so put English back for later tests.
  await page.getByRole('button', { name: 'اللغة' }).click();
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('menuitem', { name: 'English' }).click();
  await saved;
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await page.locator('mat-toolbar button').last().click();
  await page.getByRole('menuitem', { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/projects');
  await expect(page).toHaveURL(/\/login/);
});
