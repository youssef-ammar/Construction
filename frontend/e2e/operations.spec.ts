import { join } from 'node:path';
import { Page, expect, test } from '@playwright/test';

/** Runs after critical.spec.ts, which creates the owner's projects and the manager Paula. */
const PASSWORD = 'Correct-horse-1';
const shots = process.env['E2E_SHOTS'];
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(500); // let animations and toasts settle
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};
const today = new Date().toISOString().slice(0, 10);
const plus = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The app opens on quick entry; these journeys start from the dashboard.
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
}
const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', { name, exact: true }).first().click();
async function openProject(page: Page, tab: string) {
  await nav(page, 'Projects');
  await page.getByRole('link', { name: 'Harbour Tower' }).click();
  await page.getByRole('tab', { name: tab, exact: true }).click();
}
async function choose(page: Page, label: string, option: string | RegExp) {
  await page.getByRole('dialog').getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option }).click();
  await page.keyboard.press('Escape').catch(() => undefined);
}
const save = async (page: Page) => {
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

test.describe.configure({ mode: 'serial' });
const problems: string[] = [];
test.beforeEach(({ page }) => {
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('Failed to load resource') && problems.push(m.text()));
});
test.afterEach(() => expect(problems).toEqual([]));

test('owner records an employee with pay and assigns them', async ({ page }) => {
  await signIn(page, 'owner@e2e.test');
  await nav(page, 'Workforce');
  await page.getByRole('button', { name: 'New employee' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Employee number').fill('E-001');
  await dialog.getByLabel('First name').fill('Paula');
  await dialog.getByLabel('Last name').fill('Manager');
  await choose(page, 'User account', /Paula Manager/);
  await save(page);
  await page.getByRole('link', { name: 'Paula Manager' }).click();
  await page.getByRole('button', { name: 'Set pay' }).click();
  await dialog.getByLabel('Hourly rate').fill('20');
  await save(page);
  await expect(page.getByText(/20\.000/)).toBeVisible();

  await openProject(page, 'Team');
  await page.getByRole('button', { name: 'Assign employee' }).click();
  await choose(page, 'Employee', /Paula Manager/);
  await save(page);
  await expect(page.getByRole('cell', { name: 'E-001' })).toBeVisible();

  await nav(page, 'Workforce');
  await page.getByLabel('Search').fill('zzz');
  await expect(page.getByRole('link', { name: 'Paula Manager' })).toHaveCount(0);
  await page.getByLabel('Search').fill('paula');
  await expect(page.getByRole('link', { name: 'Paula Manager' })).toBeVisible();
  await shot(page, '23-workforce');
});

test('manager plans, tracks a task and submits a daily report', async ({ page }) => {
  await signIn(page, 'paula@e2e.test');
  await openProject(page, 'Plan');
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Add phase' }).click();
  await dialog.getByLabel('Name').fill('Foundations');
  await dialog.getByLabel('Weight').fill('2');
  await save(page);
  await page.getByRole('button', { name: 'Report progress' }).click();
  await dialog.getByLabel('Progress (%)').fill('40');
  await save(page);
  await expect(page.getByText(/Awaiting approval: 40%/)).toBeVisible();
  // Nobody approves their own measurement.
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add milestone' }).click();
  await dialog.getByLabel('Name').fill('Slab poured');
  // Dates are picked in the calendar, not typed.
  await dialog.locator('app-date').click();
  const due = new Date(plus(5));
  if (due.getMonth() !== new Date(today).getMonth()) await page.getByRole('button', { name: 'Next month' }).click();
  await page.getByRole('button', { name: due.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), exact: true }).click();
  await save(page);
  await page.getByRole('button', { name: 'Add site' }).click();
  await dialog.getByLabel('Name').fill('North yard');
  await save(page);

  await openProject(page, 'Tasks');
  for (const [title, from, to] of [['Excavate trench', today, plus(3)], ['Pour footing', plus(2), plus(9)]]) {
    await page.getByRole('button', { name: 'New task' }).click();
    await dialog.getByLabel('Title').fill(title!);
    await dialog.getByLabel('Start').fill(from!);
    await dialog.getByLabel('Deadline').fill(to!);
    await choose(page, 'Assignees', /Paula Manager/);
    await save(page);
  }
  await page.getByRole('row', { name: /Excavate trench/ }).getByRole('button', { name: 'Edit' }).click();
  await dialog.getByRole('button', { name: 'Change status' }).click();
  await page.getByRole('menuitem', { name: 'In progress' }).click();
  await dialog.getByLabel('Write a comment').fill('Excavator on site');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog.getByText('Excavator on site')).toBeVisible();
  await shot(page, '10-task');
  await dialog.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('radio', { name: 'Board' }).click();
  // Drag the second task into "In progress" with the mouse.
  const card = page.locator('.card', { hasText: 'Pour footing' });
  const lane = page.getByRole('region', { name: 'In progress' });
  const from = (await card.boundingBox())!;
  const to = (await lane.boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + from.height - 8);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 12 });
  await page.mouse.up();
  await expect(lane.getByText('Pour footing')).toBeVisible();
  await page.reload();
  await page.getByRole('radio', { name: 'Board' }).click();
  await expect(lane.getByText('Pour footing')).toBeVisible();
  await shot(page, '11-board');
  await page.getByRole('radio', { name: 'Calendar' }).click();
  await shot(page, '12-calendar');
  await page.getByRole('radio', { name: 'Gantt' }).click();
  await expect(page.locator('.gantt-bar')).toHaveCount(2);
  await shot(page, '13-gantt');

  await openProject(page, 'Daily reports');
  await page.getByRole('link', { name: 'New report' }).click();
  await page.getByLabel('Workers present').fill('12');
  await page.getByLabel('Work performed').fill('Trench excavation, 40 m');
  await page.getByText('More details').click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByLabel('Description').fill('Concrete C25');
  await page.getByLabel('Quantity').fill('6');
  await page.getByLabel('Unit').fill('m3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/reports\/[0-9a-f-]{36}$/);
  await page.locator('input[type=file]').setInputFiles({ name: 'site.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });
  await expect(page.getByText('site.pdf')).toBeVisible();
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('.badge[data-status=SUBMITTED]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await shot(page, '14-report');

  await nav(page, 'My work');
  await page.getByRole('button', { name: 'Check in' }).first().click();
  await page.getByRole('button', { name: 'Check out' }).click();
  await page.getByRole('button', { name: 'Add time' }).click();
  await save(page);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.locator('.badge[data-status=SUBMITTED]')).toBeVisible();
  await page.getByRole('button', { name: 'Request leave' }).click();
  await dialog.getByLabel('From').fill(plus(20));
  await dialog.getByLabel('To').fill(plus(22));
  await save(page);
  await shot(page, '15-my-work');
});

test('owner reviews the queue, exports the report and sees real figures', async ({ page }) => {
  await signIn(page, 'owner@e2e.test');
  await nav(page, 'Approvals');
  await expect(page.getByRole('row')).toHaveCount(5); // header + report, progress, leave, timesheet
  await shot(page, '16-approvals');
  await page.getByRole('row', { name: /Daily report/ }).getByRole('link').click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('.badge[data-status=APPROVED]')).toBeVisible();
  await page.getByRole('link', { name: 'Export' }).click();
  await expect(page.getByText('Concrete C25')).toBeVisible();
  await expect(page.getByText('E2E Construction')).toBeVisible();
  await shot(page, '17-print');

  await page.goto('/time');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('.badge[data-status=APPROVED]')).toBeVisible();
  await page.getByRole('tab', { name: 'Timesheets' }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('.badge[data-status=APPROVED]')).toBeVisible();
  await shot(page, '24-timesheets');

  await openProject(page, 'Plan');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('40%').first()).toBeVisible();
  await shot(page, '18-plan');
  await page.getByRole('tab', { name: 'Attendance' }).click();
  await expect(page.getByText('Paula Manager')).toBeVisible();
  await shot(page, '19-attendance');

  await nav(page, 'Dashboard');
  await expect(page.locator('.flow > div')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Urgent' })).toBeVisible();
  await shot(page, '20-dashboard');

  await page.getByRole('button', { name: 'Language' }).click();
  await page.getByRole('menuitem', { name: 'العربية' }).click();
  await page.getByRole('button', { name: 'تبديل الوضع الداكن' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await shot(page, '21-dashboard-ar-dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await page.locator('mat-sidenav-content main').boundingBox())!.width).toBeGreaterThan(380);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // Nothing may be cut off: every card ends inside the screen.
  await expect
    .poll(() => page.evaluate(() => [...document.querySelectorAll('main mat-card, main .tile')].every((e) => {
      const box = e.getBoundingClientRect();
      return box.left >= 0 && box.right <= window.innerWidth;
    })))
    .toBe(true);
  await shot(page, '22-dashboard-phone');
  // Leave the account as it was for any later run.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'اللغة' }).click();
  await page.getByRole('menuitem', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});
