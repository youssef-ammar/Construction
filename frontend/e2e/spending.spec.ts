import { join } from 'node:path';
import { Page, expect, test } from '@playwright/test';

/** Runs last: the owner follows a project's money, from attendance and receipts to the dashboard. */
const PASSWORD = 'Correct-horse-1';
const shots = process.env['E2E_SHOTS'];
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};

test('the owner sees where the money goes', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Failed to load resource') && problems.push(m.text()));
  const dialog = page.getByRole('dialog');
  const save = async () => {
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
  };
  const tile = (name: string) => page.locator('.tile').filter({ has: page.getByText(name, { exact: true }) }).locator('b');
  const nav = (name: string) => page.getByRole('navigation').getByRole('link', { name, exact: true }).first().click();
  const openProject = async (tab: string) => {
    await nav('Projects');
    await page.getByRole('link', { name: 'Hill School' }).click();
    await page.getByRole('tab', { name: tab, exact: true }).click();
  };

  await page.goto('/login');
  await page.getByLabel('Email').fill('owner@e2e.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

  await nav('Workforce');
  await page.getByRole('button', { name: 'New employee' }).click();
  await dialog.getByLabel('Employee number').fill('E-002');
  await dialog.getByLabel('First name').fill('Mo');
  await dialog.getByLabel('Last name').fill('Mason');
  await save();

  await openProject('Team');
  await page.getByRole('button', { name: 'Assign employee' }).click();
  await dialog.getByRole('combobox', { name: 'Employee' }).click();
  await page.getByRole('option', { name: /Mo Mason/ }).click();
  await save();

  // Marked present before any rate is set: the money screen must say so instead of showing zero silently.
  await page.getByRole('tab', { name: 'Attendance' }).click();
  await page.getByRole('button', { name: 'All present' }).click();
  await page.getByRole('button', { name: 'Save day' }).click();
  await expect(page.getByRole('button', { name: 'Save day' })).toBeDisabled();
  await page.getByRole('tab', { name: 'Money' }).click();
  await expect(page.getByRole('alert')).toContainText('Mo Mason');

  await nav('Workforce');
  await page.getByRole('link', { name: 'Mo Mason' }).click();
  await page.getByRole('button', { name: 'Set pay' }).click();
  await dialog.getByLabel('Hourly rate').fill('7,5');
  await save();

  await openProject('Money');
  await expect(tile('Spent')).toHaveText(/60\.000/);
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByRole('menuitem', { name: 'Material supplier' }).click();
  await dialog.getByLabel('Amount').fill('1250,500'); // comma decimal, as typed in Tunisia
  await dialog.getByRole('button', { name: 'New supplier' }).click();
  await page.getByRole('dialog').last().getByLabel('Name').fill('Cement Co');
  await page.getByRole('dialog').last().getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await save();
  await expect(tile('Spent')).toHaveText(/1,310\.500/);
  await page.getByRole('button', { name: 'Add money received' }).click();
  await dialog.getByLabel('Amount').fill('5000');
  await save();
  await expect(tile('Received from client')).toHaveText(/5,000\.000/);

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add receipt photo' }).click();
  await (await chooser).setFiles({ name: 'receipt.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download' }).click();
  expect((await downloaded).suggestedFilename()).toBe('receipt.pdf');
  await expect(page.locator('canvas')).toHaveCount(2);
  await shot(page, '30-money');

  await page.getByRole('button', { name: 'Cancel this entry' }).first().click();
  await dialog.getByLabel('Reason').fill('Wrong project');
  await save();
  await expect(tile('Spent')).toHaveText(/60\.000/);
  await expect(page.getByText('Cancelled: Wrong project').first()).toBeVisible(); // the expense and its payment

  await nav('Dashboard');
  const row = page.locator('.bar-row', { hasText: 'Hill School' });
  await expect(row).toContainText('5,000.000');
  await expect(page.locator('.flow-in')).toContainText('5,000.000');
  await shot(page, '31-dashboard-money');

  await page.getByRole('button', { name: 'Language' }).click();
  await page.getByRole('menuitem', { name: 'العربية' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await row.getByRole('link', { name: 'Hill School' }).click();
  // No contract value was entered for this project, so nothing claims the client owes money.
  await expect(page.locator('.tile')).toHaveCount(8);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('main mat-card, main .tile')].every((e) => {
    const box = e.getBoundingClientRect();
    const figure = e.querySelector('b');
    return box.left >= 0 && box.right <= window.innerWidth && (!figure || figure.scrollWidth <= figure.clientWidth);
  }))).toBe(true);
  await shot(page, '32-money-ar-phone');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'اللغة' }).click();
  await page.getByRole('menuitem', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  // A 10,000 bill with 4,000 paid: only the 4,000 has left, and the rest is still owed.
  await openProject('Money');
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByRole('menuitem', { name: 'Material supplier' }).click();
  await dialog.getByLabel('Amount', { exact: true }).fill('10000');
  await dialog.getByRole('button', { name: 'New supplier' }).click();
  await page.getByRole('dialog').last().getByLabel('Name').fill('Steel Co');
  await page.getByRole('dialog').last().getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await dialog.getByRole('combobox', { name: 'Paid now' }).click();
  await page.getByRole('option', { name: 'Nothing yet' }).click();
  await save();
  await page.getByRole('button', { name: 'Record a payment' }).click();
  await dialog.getByLabel('Amount').fill('4000');
  await save();
  await expect(tile('Money paid out')).toHaveText(/4,000\.000/);
  await expect(tile('Still to pay')).toHaveText(/6,060\.000/); // the rest of the bill and the unpaid day
  await expect(page.getByRole('row', { name: /Steel Co/ }).first()).toContainText('Partly paid');

  await page.getByRole('button', { name: 'Add invoice' }).click();
  await dialog.getByLabel('Client').fill('Ministry');
  await dialog.getByLabel('Amount').fill('8000');
  await save();
  await expect(tile('Still to receive')).toHaveText(/8,000\.000/);
  await shot(page, '33-money-ledger');

  await nav('Company money');
  await expect(tile('Money paid out')).toHaveText(/4,000\.000/);
  await page.getByRole('tab', { name: 'Expenses' }).click();
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByRole('menuitem', { name: 'Other expense' }).click();
  await dialog.getByLabel('Amount', { exact: true }).fill('900');
  await dialog.getByLabel('Paid to').fill('Office landlord');
  await save();
  await expect(tile('General expenses')).toHaveText(/900\.000/);
  await expect(tile('Money paid out')).toHaveText(/4,900\.000/);
  await shot(page, '34-company-money');
  expect(problems).toEqual([]);
});
