import { addDays, todayIn } from '../src/common/dates';
import { PASSWORD, startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;

const today = todayIn('UTC');
const EMAIL = 'boss@works.test';
let h: Harness;
let boss: Session, rival: Session, pm: Session, supervisor: Session;
let first: string, project: string, rivalCompany: string;

beforeAll(async () => {
  h = await startHarness();
  const company = await h.company('worksco');
  first = company.id;
  const bossId = await company.user(EMAIL, 'company_owner');
  await h.owner.user.update({ where: { id: bossId }, data: { isPlatformAdmin: true, language: 'fr' } });
  await h.owner.company.update({ where: { id: first }, data: { timezone: 'Africa/Tunis' } });
  const pmId = await company.user('pm@works.test');
  const supervisorId = await company.user('site@works.test');
  const other = await h.company('rivalworks');
  rivalCompany = other.id;
  await other.user('boss@rivalworks.test', 'company_owner');
  boss = await h.login(EMAIL);
  rival = await h.login('boss@rivalworks.test');
  project = (await boss.post('/projects', { reference: 'W-1', name: 'Villa', contractValue: '25250' }).expect(201)).body.id;
  await boss.post(`/projects/${project}/members`, { userId: pmId, roleId: company.roles.project_manager }).expect(204);
  await boss.post(`/projects/${project}/members`, { userId: supervisorId, roleId: company.roles.site_supervisor }).expect(204);
  pm = await h.login('pm@works.test');
  supervisor = await h.login('site@works.test');
});
afterAll(() => h?.stop());

const works = async () => (await boss.get(`/projects/${project}/works`).expect(200)).body;
const add = async (body: object) => (await boss.post(`/projects/${project}/works`, { date: today, supplement: false, ...body }).expect(201)).body.id as string;
const finance = async () => (await boss.get('/finance/summary').expect(200)).body;

describe('contract work and supplements', () => {
  let foundations: string, tiling: string, wall: string;

  it('prices work as a whole or by quantity', async () => {
    foundations = await add({ name: 'Foundations', price: '20000' });
    tiling = await add({ name: 'Tiling', quantity: '150', unit: 'm²', price: '35' });
    expect(await works()).toMatchObject({ contract: { total: '25250.000', notExecuted: '25250.000' }, supplements: { total: '0.000' }, contractValue: '25250.000' });
  });

  const choose = (id: string, status: string) => boss.post(`/projects/${project}/works/${id}/status`, { status });

  it('counts each work under the status chosen for it, not done until then', async () => {
    expect((await works()).items[0]).toMatchObject({ status: 'notExecuted', notExecuted: '20000.000' });
    await choose(foundations, 'executedUnpaid').expect(204);
    await choose(tiling, 'executedPaid').expect(204);
    const { items, all } = await works();
    expect(items[0]).toMatchObject({ status: 'executedUnpaid', executedUnpaid: '20000.000', notExecuted: '0.000' });
    expect(all).toEqual({ total: '25250.000', executedPaid: '5250.000', executedUnpaid: '20000.000', notExecuted: '0.000', advance: '0.000' });
    // Choosing a status records no money and leaves the progress alone.
    expect(items[1]).toMatchObject({ executed: '0', outstanding: '5250.000' });
    await choose(tiling, 'notExecuted').expect(204);
    await choose(tiling, 'done').expect(400);
  });

  it('keeps progress and payments apart from the status', async () => {
    await boss.post(`/projects/${project}/works/${foundations}/progress`, { executed: '60' }).expect(204);
    await boss.post(`/projects/${project}/works/${tiling}/progress`, { executed: '40' }).expect(204);
    await boss.post(`/projects/${project}/payments`, { date: today, amount: '5000', workItemId: foundations, method: 'CHEQUE' }).expect(201);
    const { items } = await works();
    expect(items[0]).toMatchObject({ status: 'executedUnpaid', executedUnpaid: '20000.000', percent: 60, outstanding: '15000.000' });
    expect(items[1]).toMatchObject({ status: 'notExecuted', percent: 26.7 });
  });

  it('takes supplements at any time, apart from the contract', async () => {
    wall = await add({ name: 'Garden wall', price: '3000', supplement: true, date: addDays(today, -30) });
    expect(await works()).toMatchObject({ contract: { total: '25250.000' }, supplements: { total: '3000.000' }, all: { total: '28250.000' } });
  });

  it('has a status for work paid before it is done', async () => {
    await boss.post(`/projects/${project}/payments`, { date: today, amount: '1000', workItemId: wall }).expect(201);
    await choose(wall, 'advance').expect(204);
    expect((await works()).supplements).toMatchObject({ notExecuted: '0.000', advance: '3000.000' });
  });

  it('refuses figures that contradict each other', async () => {
    const at = `/projects/${project}/works`;
    await boss.post(`/projects/${project}/payments`, { date: today, amount: '15000.001', workItemId: foundations }).expect(409);
    await boss.post(`${at}/${foundations}/progress`, { executed: '100.001' }).expect(400);
    await boss.patch(`${at}/${foundations}`, { name: 'Foundations', date: today, price: '4999' }).expect(409);
    await boss.patch(`${at}/${tiling}`, { name: 'Tiling', date: today, quantity: '39', price: '35' }).expect(409);
    await boss.post(`${at}/${wall}/cancel`, { reason: 'mistake' }).expect(409);
    await boss.post(at, { name: 'Free', date: today, price: '0', supplement: false }).expect(400);
    const both = await Promise.all([1, 2].map(() => boss.post(`/projects/${project}/payments`, { date: today, amount: '3000', workItemId: tiling })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('asks again how much is done when a price stops being by quantity', async () => {
    const id = await add({ name: 'Paint', quantity: '200', price: '10' });
    await boss.post(`/projects/${project}/works/${id}/progress`, { executed: '150' }).expect(204);
    await boss.patch(`/projects/${project}/works/${id}`, { name: 'Paint', date: today, price: '2000' }).expect(200);
    expect((await works()).items.find((i: { id: string }) => i.id === id)).toMatchObject({ quantity: null, executed: '0', status: 'notExecuted', notExecuted: '2000.000' });
    await boss.post(`/projects/${project}/works/${id}/cancel`, { reason: 'not wanted' }).expect(204);
    expect((await works()).all.total).toBe('28250.000');
  });

  it('is open to project managers, closed to site staff and other companies', async () => {
    await pm.get(`/projects/${project}/works`).expect(200);
    await pm.post(`/projects/${project}/works/${tiling}/progress`, { executed: '50' }).expect(204);
    await supervisor.get(`/projects/${project}/works`).expect(403);
    await supervisor.post(`/projects/${project}/works/${tiling}/status`, { status: 'executedPaid' }).expect(403);
    await supervisor.post(`/projects/${project}/works/${tiling}/progress`, { executed: '60' }).expect(403);
    await rival.get(`/projects/${project}/works`).expect(404);
    const theirs = (await rival.post('/projects', { reference: 'R-1', name: 'Theirs' }).expect(201)).body.id;
    await rival.post(`/projects/${theirs}/payments`, { date: today, amount: '1', workItemId: foundations }).expect(404);
  });
});

describe('money by source', () => {
  it('shows what comes in and goes out for each project and adds up to the totals', async () => {
    await boss.post(`/projects/${project}/expenses`, { date: today, amount: '4000', category: 'MATERIALS', paidAmount: '1500' }).expect(201);
    await boss.post('/finance/expenses', { date: today, amount: '900', category: 'OTHER', paidAmount: '900' }).expect(201);
    await boss.post('/finance/payments', { date: today, amount: '700', category: 'FINANCING' }).expect(201);
    const f = await finance();
    // Foundations are done and unpaid with 5000 of 20000 received; tiling is not done.
    expect(f.projects).toEqual([expect.objectContaining({ name: 'Villa', received: '9000.000', toReceive: '15000.000', notExecuted: '5250.000', paidOut: '1500.000', toPay: '2500.000', balance: '7500.000' })]);
    expect(f).toMatchObject({ received: '9700.000', paidOut: '2400.000', balance: '7300.000', toReceive: '15000.000', toPay: '2500.000', wageAdvances: '0.000',
      other: { received: '700.000', paidOut: '900.000' } });
    expect((await boss.get(`/projects/${project}/money`).expect(200)).body).toMatchObject({ received: '9000.000', toReceive: '15000.000' });
  });

  it('lets money received without naming a work pay for work that is done', async () => {
    await boss.post(`/projects/${project}/payments`, { date: today, amount: '2000' }).expect(201);
    expect(await works()).toMatchObject({ unassigned: '2000.000' });
    expect((await finance()).toReceive).toBe('13000.000');
  });
});

describe('one person with several companies', () => {
  const login = () => h.http().post('/api/v1/auth/login').send({ email: EMAIL, password: PASSWORD });
  const as = (token: string) => ({
    get: (url: string) => h.http().get(`/api/v1${url}`).auth(token, { type: 'bearer' }),
    post: (url: string, body: object) => h.http().post(`/api/v1${url}`).auth(token, { type: 'bearer' }).send(body),
  });
  const cookieOf = (res: { headers: Record<string, unknown> }) => String((res.headers['set-cookie'] as string[])[0]).split(';')[0]!;
  let second: string;

  it('creates another company with the same settings, for platform administrators only', async () => {
    second = (await boss.post('/auth/companies', { name: 'Second Co', currency: 'TND' }).expect(201)).body.id;
    await boss.post('/auth/companies', { name: 'second co', currency: 'TND' }).expect(409);
    await rival.post('/auth/companies', { name: 'No', currency: 'TND' }).expect(403);
    expect((await boss.get('/auth/companies').expect(200)).body).toEqual([
      { id: second, name: 'Second Co', currency: 'TND', current: false }, { id: first, name: 'worksco', currency: 'TND', current: true },
    ]);
    expect(await h.owner.company.findUnique({ where: { id: second } })).toMatchObject({ timezone: 'Africa/Tunis' });
    expect((await rival.get('/auth/companies').expect(200)).body).toHaveLength(1);
  });

  it('switches, seeing only the other company, and back', async () => {
    const signedIn = await login().expect(200);
    const before = as(signedIn.body.accessToken);
    const switched = await before.post('/auth/switch-company', { companyId: second }).expect(200);
    const there = as(switched.body.accessToken);
    expect((await there.get('/auth/me').expect(200)).body).toMatchObject({ email: EMAIL, language: 'fr', company: { id: second }, isPlatformAdmin: true });
    expect((await there.get('/projects').expect(200)).body.total).toBe(0);
    await there.get(`/projects/${project}`).expect(404);
    await there.post('/projects', { reference: 'W-1', name: 'Shop' }).expect(201);
    expect((await there.get('/finance/summary').expect(200)).body).toMatchObject({ received: '0.000', projects: [{ name: 'Shop' }] });
    // The first session is over, in both of its forms.
    await before.get('/auth/me').expect(401);
    const refresh = (cookie: string) => h.http().post('/api/v1/auth/refresh').set('X-Requested-With', 'erp').set('Cookie', cookie);
    await refresh(cookieOf(signedIn)).expect(401);
    const kept = await refresh(cookieOf(switched)).expect(200);
    const back = await as(kept.body.accessToken).post('/auth/switch-company', { companyId: first }).expect(200);
    expect((await as(back.body.accessToken).get('/projects').expect(200)).body.total).toBe(1);
  });

  it('never opens a company that is not yours, or one that is suspended', async () => {
    await boss.post('/auth/switch-company', { companyId: rivalCompany }).expect(404);
    await rival.post('/auth/switch-company', { companyId: second }).expect(404);
    await boss.post(`/platform/companies/${second}/suspend`).expect(204);
    await boss.post('/auth/switch-company', { companyId: second }).expect(404);
    expect((await boss.get('/auth/companies').expect(200)).body).toHaveLength(1);
    await boss.post(`/platform/companies/${second}/activate`).expect(204);
  });

  it('has one password and one profile, changed from any company', async () => {
    const there = as((await boss.post('/auth/switch-company', { companyId: second }).expect(200)).body.accessToken);
    const elsewhere = as((await login().expect(200)).body.accessToken);
    await there.post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Another-horse-2' }).expect(204);
    await elsewhere.get('/auth/me').expect(401);
    await there.get('/auth/me').expect(200);
    await login().expect(401);
    const again = await h.http().post('/api/v1/auth/login').send({ email: EMAIL, password: 'Another-horse-2' }).expect(200);
    expect((await as(again.body.accessToken).get('/auth/me').expect(200)).body.company.id).toBe(first);
    await h.http().patch('/api/v1/auth/me').auth(again.body.accessToken, { type: 'bearer' }).send({ language: 'ar' }).expect(204);
    expect((await there.get('/auth/me').expect(200)).body.language).toBe('ar');
  });

  it('still refuses a second login with the same email', async () => {
    const admin = await h.owner.user.findFirstOrThrow({ where: { companyId: rivalCompany } });
    await expect(h.owner.user.create({ data: { companyId: rivalCompany, email: EMAIL, firstName: 'X', lastName: 'Y', passwordHash: admin.passwordHash } })).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('fixed charges of the company', () => {
  // The other company's owner: earlier tests change the first owner's password.
  const listed = async () => (await rival.get('/finance/expenses').expect(200)).body;
  const back = addDays(today, -40);
  let id: string;

  it('creates an expense to pay for every month since the first date, once', async () => {
    id = (await rival.post('/finance/charges', { name: 'Office rent', amount: '800', category: 'OTHER', firstDate: back }).expect(201)).body.id;
    const first = await listed();
    expect(first.total).toBe(2);
    expect(first.items[0]).toMatchObject({ payee: 'Office rent', amount: '800.000', paid: '0.000', outstanding: '800.000' });
    await rival.get('/finance/summary').expect(200);
    expect((await listed()).total).toBe(2);
  });

  it('does not bring back a cancelled month, and keeps past months when changed or stopped', async () => {
    const item = (await listed()).items[0].id;
    await rival.post(`/finance/expenses/${item}/cancel`, { reason: 'not this month' }).expect(204);
    await rival.patch(`/finance/charges/${id}`, { name: 'Office rent', amount: '900', category: 'OTHER' }).expect(200);
    const after = await listed();
    expect(after.total).toBe(2);
    expect(after.items.map((e: { amount: string }) => e.amount)).toEqual(['800.000', '800.000']);
    await rival.post(`/finance/charges/${id}/stop`).expect(204);
    expect((await rival.get('/finance/charges').expect(200)).body.items).toEqual([]);
    expect((await listed()).total).toBe(2);
  });

  it('refuses a first date long past and keeps companies apart', async () => {
    await rival.post('/finance/charges', { name: 'Old', amount: '1', category: 'OTHER', firstDate: addDays(today, -400) }).expect(400);
    await supervisor.get('/finance/charges').expect(403);
  });
});

describe('categories the company adds itself', () => {
  // The other company's owner: earlier tests change the first owner's password.
  // Main d'œuvre is always listed; these tests are about the others.
  const own = async () => (await rival.get('/expense-categories').expect(200)).body.items.filter((c: { base: string }) => c.base !== 'LABOUR');
  const spend = (body: object) => rival.post('/finance/expenses', { date: today, category: 'OTHER', ...body });
  let tips: string;

  it('adds a category once and shows what was spent on it', async () => {
    tips = (await rival.post('/expense-categories', { name: 'Tips' }).expect(201)).body.id;
    await rival.post('/expense-categories', { name: 'tips' }).expect(409);
    await spend({ amount: '12.500', customCategoryId: tips }).expect(201);
    await spend({ amount: '7', customCategoryId: tips, date: addDays(today, -40) }).expect(201);
    expect(await own()).toMatchObject([{ id: tips, name: 'Tips', flow: 'EXPENSE', archived: false, month: '12.500', total: '19.500', suppliers: [] }]);
    expect((await rival.get('/finance/expenses').expect(200)).body.items.some((e: { categoryName: string }) => e.categoryName === 'Tips')).toBe(true);
  });

  it('keeps the history of a removed category and hides it from new expenses', async () => {
    await rival.delete(`/expense-categories/${tips}`).expect(204);
    expect(await own()).toMatchObject([{ archived: true, total: '19.500' }]);
    await spend({ amount: '1', customCategoryId: tips }).expect(400);
  });

  it('is closed to people without expenses and to other companies', async () => {
    await supervisor.get('/expense-categories').expect(403);
    await spend({ amount: '1', customCategoryId: '00000000-0000-4000-8000-000000000000' }).expect(400);
  });
});

describe('providers of a category and categories of revenue', () => {
  const find = async (id: string) => (await rival.get('/expense-categories').expect(200)).body.items.find((c: { id: string }) => c.id === id);
  const create = async (name: string, flow?: string) => (await rival.post('/expense-categories', { name, flow }).expect(201)).body.id as string;

  it('lets one provider serve two categories, and leaves them in one when removed from the other', async () => {
    const paint = await create('Paint');
    const glass = await create('Glass');
    const id = (await rival.post(`/expense-categories/${paint}/suppliers`, { name: 'Samir' }).expect(201)).body.id;
    expect((await rival.post(`/expense-categories/${glass}/suppliers`, { name: 'samir' }).expect(201)).body.id).toBe(id);
    await rival.post('/finance/expenses', { date: today, amount: '30', category: 'OTHER', customCategoryId: glass, supplierId: id }).expect(201);
    await rival.delete(`/expense-categories/${paint}/suppliers/${id}`).expect(204);
    expect((await find(paint)).suppliers).toEqual([]);
    expect(await find(glass)).toMatchObject({ total: '30.000', suppliers: [{ name: 'Samir' }] });
    await rival.post('/finance/expenses', { date: today, amount: '1', category: 'OTHER', customCategoryId: paint, supplierId: id }).expect(400);
  });

  it('puts a material supplier in the category of materials, which counts what is bought by kind', async () => {
    const supplier = (await rival.post('/suppliers', { name: 'Brick Co', kind: 'MATERIALS' }).expect(201)).body.id;
    const materials = (await rival.get('/expense-categories').expect(200)).body.items.find((c: { base: string }) => c.base === 'MATERIALS');
    expect(materials.suppliers).toContainEqual(expect.objectContaining({ id: supplier }));
    await rival.post('/finance/expenses', { date: today, amount: '45', category: 'MATERIALS', supplierId: supplier }).expect(201);
    expect((await find(materials.id)).total).toBe('45.000');
  });

  it('adds up revenue by its own categories and lists what was typed in', async () => {
    const sales = await create('Scrap sales', 'REVENUE');
    await rival.post('/finance/payments', { date: today, amount: '120', customCategoryId: sales, party: 'Scrap yard' }).expect(201);
    expect(await find(sales)).toMatchObject({ flow: 'REVENUE', total: '120.000' });
    await rival.post('/finance/expenses', { date: today, amount: '1', category: 'OTHER', customCategoryId: sales }).expect(400);
    const recent = (await rival.get('/finance/recent').expect(200)).body.items;
    expect(recent[0]).toMatchObject({ flow: 'REVENUE', category: 'Scrap sales', who: 'Scrap yard', amount: '120.000' });
  });
});

describe('traites and the work money is for', () => {
  const stats = async () => (await rival.get('/finance/statistics').expect(200)).body;

  it('keeps a traite we give unpaid until it is marked paid', async () => {
    const before = (await stats()).company.expenses;
    await rival.post('/finance/expenses', { date: today, amount: '300', category: 'OTHER', method: 'TRAITE' }).expect(400);
    await rival.post('/finance/expenses', { date: today, amount: '300', category: 'OTHER', payee: 'Traite Co', method: 'TRAITE', dueDate: addDays(today, 20), paidAmount: '300' }).expect(201);
    let now = await stats();
    expect(Number(now.company.expenses.alert) - Number(before.alert)).toBe(300);
    expect(now.company.expenses.paid).toBe(before.paid);
    const due = now.traites.find((t: { party: string }) => t.party === 'Traite Co');
    await rival.post(`/treasury/dues/${due.id}/settle`, { date: today }).expect(204);
    now = await stats();
    expect(now.company.expenses.alert).toBe(before.alert);
    expect(Number(now.company.expenses.paid) - Number(before.paid)).toBe(300);
  });

  it('counts a traite received at once, and adds up each work', async () => {
    const project = (await rival.post('/projects', { reference: 'TR-1', name: 'Traite house' }).expect(201)).body.id;
    await rival.post(`/projects/${project}/works`, { name: 'Tiling', date: today, price: '1000', supplement: false }).expect(201);
    const work = (await rival.get('/finance/targets').expect(200)).body.projects.find((p: { id: string }) => p.id === project).works[0].id;
    await rival.post(`/projects/${project}/expenses`, { date: today, amount: '80', category: 'OTHER', workItemId: work }).expect(201);
    await rival.post(`/projects/${project}/payments`, { date: today, amount: '400', method: 'TRAITE', dueDate: addDays(today, 60), workItemId: work }).expect(201);
    const mine = (await stats()).projects.find((p: { id: string }) => p.id === project);
    expect(mine.revenues.paid).toBe('400.000');
    expect(mine.works).toMatchObject([{ name: 'Tiling', spent: '80.000', received: '400.000' }]);
    await rival.post('/finance/expenses', { date: today, amount: '1', category: 'OTHER', workItemId: work }).expect(400);
  });
});

describe('workers, pointage and their monthly card', () => {
  const day = today;
  const month = today.slice(0, 7);

  it('points a worker on a project for that day only, and works out what is left', async () => {
    const worker = (await rival.post('/ouvriers', { firstName: 'Karim', lastName: 'Test', dailyRate: '60' }).expect(201)).body.id;
    const project = (await rival.post('/projects', { reference: 'PT-1', name: 'Pointed' }).expect(201)).body.id;
    const other = (await rival.post('/projects', { reference: 'PT-2', name: 'Other' }).expect(201)).body.id;
    await rival.put('/pointage', { date: day, projectId: project, entries: [{ employeeId: worker, days: 0.5, overtimeAmount: '15' }] }).expect(204);
    await rival.put('/pointage', { date: day, projectId: other, entries: [{ employeeId: worker, days: 1 }] }).expect(400);
    await rival.put('/pointage', { date: day, projectId: other, entries: [{ employeeId: worker, days: 0.5 }] }).expect(204);
    expect((await rival.get(`/projects/${project}/employees`).expect(200)).body).toEqual([]);
    const sheet = (await rival.get(`/pointage?date=${day}&projectId=${project}`).expect(200)).body;
    expect(sheet.rows.find((r: { employeeId: string }) => r.employeeId === worker)).toMatchObject({ days: 0.5, overtimeAmount: '15.000', elsewhere: 0.5 });
    await rival.post(`/ouvriers/${worker}/bonuses`, { date: day, amount: '20' }).expect(201);
    await rival.post(`/payroll/${worker}/payments`, { date: day, amount: '30', method: 'CASH' }).expect(201);
    const card = (await rival.get(`/ouvriers/${worker}/fiche?month=${month}`).expect(200)).body;
    expect(card.totals).toEqual({ worked: 1, wages: '60.000', overtime: '15.000', bonus: '20.000', acompte: '30.000', rest: '65.000' });
    expect(card.days[Number(day.slice(8)) - 1]).toMatchObject({ worked: 1, acompte: '30.000' });
    const labour = (await rival.get('/expense-categories').expect(200)).body.items.find((c: { base: string }) => c.base === 'LABOUR');
    expect(labour.suppliers).toContainEqual(expect.objectContaining({ id: worker, total: '30.000', outstanding: '65.000' }));
    await rival.delete(`/expense-categories/${labour.id}`).expect(400);
  });
});

describe('the list of traites', () => {
  const list = async () => (await rival.get('/treasury').expect(200)).body.register as { id: string; party: string; dueDate: string | null; bank: string | null }[];

  it('keeps a bank, accepts an amount with no date and lets an entry be corrected', async () => {
    const due = { direction: 'PAY', kind: 'TRAITE', party: 'Dated Co', amount: '1258.17', dueDate: addDays(today, 7), bank: 'Test Bank' };
    await rival.post('/treasury/dues', due).expect(204);
    await rival.post('/treasury/dues', { direction: 'PAY', kind: 'OTHER', party: 'Undated Co', amount: '600' }).expect(204);
    let rows = await list();
    expect(rows.find((d) => d.party === 'Dated Co')).toMatchObject({ bank: 'Test Bank', dueDate: addDays(today, 7) });
    // What has no date comes last.
    expect(rows[rows.length - 1]).toMatchObject({ party: 'Undated Co', dueDate: null });
    const id = rows.find((d) => d.party === 'Undated Co')!.id;
    await rival.patch(`/treasury/dues/${id}`, { party: 'Undated Co', amount: '650', dueDate: addDays(today, 3), bank: 'Other Bank' }).expect(204);
    rows = await list();
    expect(rows.find((d) => d.id === id)).toMatchObject({ amount: '650.000', bank: 'Other Bank' });
  });
});

describe('access by pages', () => {
  it('opens only the pages given, hides amounts there and leaves removing to the owner', async () => {
    const id = (await rival.post('/users', { email: 'clerk@rivalworks.test', firstName: 'Ca', lastName: 'Clerk', roleIds: [] }).expect(201)).body.id as string;
    const passwordHash = (await h.owner.user.findFirstOrThrow({ where: { email: 'boss@rivalworks.test' } })).passwordHash;
    await h.owner.user.update({ where: { id }, data: { passwordHash } });
    await rival.put(`/users/${id}/access`, { pages: [{ page: 'treasury', amounts: false }] }).expect(204);
    const clerk = await h.login('clerk@rivalworks.test');

    expect((await clerk.get('/auth/me').expect(200)).body.pages).toEqual({ treasury: false });
    const { register } = (await clerk.get('/treasury').expect(200)).body as { register: { id: string; amount: string }[] };
    expect(register.length).toBeGreaterThan(0);
    expect(register.every((d) => d.amount === '•••')).toBe(true);
    await clerk.post(`/treasury/dues/${register[0]!.id}/cancel`, { reason: 'x' }).expect(403);
    await clerk.get('/payroll').expect(403);
    await clerk.get(`/users/${id}/access`).expect(403);

    await rival.put(`/users/${id}/access`, { pages: [{ page: 'treasury', amounts: true }] }).expect(204);
    expect((await clerk.get('/treasury').expect(200)).body.register[0].amount).toMatch(/^\d+\.\d{3}$/);
    await rival.put(`/users/${id}/access`, { pages: [] }).expect(204);
    await clerk.get('/treasury').expect(403);
  });
});
