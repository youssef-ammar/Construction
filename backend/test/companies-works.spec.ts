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

  it('splits it into done and paid, done and unpaid, not done', async () => {
    await boss.post(`/projects/${project}/works/${foundations}/progress`, { executed: '60' }).expect(204);
    await boss.post(`/projects/${project}/works/${tiling}/progress`, { executed: '40' }).expect(204);
    await boss.post(`/projects/${project}/payments`, { date: today, amount: '5000', workItemId: foundations, method: 'CHEQUE' }).expect(201);
    const { items, all } = await works();
    expect(items[0]).toMatchObject({ executedPaid: '5000.000', executedUnpaid: '7000.000', notExecuted: '8000.000', advance: '0.000', percent: 60 });
    expect(items[1]).toMatchObject({ executedUnpaid: '1400.000', notExecuted: '3850.000', percent: 26.7 });
    expect(all).toEqual({ total: '25250.000', executedPaid: '5000.000', executedUnpaid: '8400.000', notExecuted: '11850.000', advance: '0.000' });
  });

  it('takes supplements at any time, apart from the contract', async () => {
    wall = await add({ name: 'Garden wall', price: '3000', supplement: true, date: addDays(today, -30) });
    expect(await works()).toMatchObject({ contract: { total: '25250.000' }, supplements: { total: '3000.000' }, all: { total: '28250.000' } });
  });

  it('keeps money paid ahead of the work apart', async () => {
    await boss.post(`/projects/${project}/payments`, { date: today, amount: '1000', workItemId: wall }).expect(201);
    expect((await works()).supplements).toMatchObject({ executedPaid: '0.000', executedUnpaid: '0.000', notExecuted: '2000.000', advance: '1000.000' });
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
    expect((await works()).items.find((i: { id: string }) => i.id === id)).toMatchObject({ quantity: null, executed: '0', notExecuted: '2000.000' });
    await boss.post(`/projects/${project}/works/${id}/cancel`, { reason: 'not wanted' }).expect(204);
    expect((await works()).all.total).toBe('28250.000');
  });

  it('is open to project managers, closed to site staff and other companies', async () => {
    await pm.get(`/projects/${project}/works`).expect(200);
    await pm.post(`/projects/${project}/works/${tiling}/progress`, { executed: '50' }).expect(204);
    await supervisor.get(`/projects/${project}/works`).expect(403);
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
    // Foundations 5000, wall 1000, tiling 3000 of which 1750 is done.
    expect(f.projects).toEqual([expect.objectContaining({ name: 'Villa', received: '9000.000', toReceive: '7000.000', notExecuted: '12250.000', paidOut: '1500.000', toPay: '2500.000', balance: '7500.000' })]);
    expect(f).toMatchObject({ received: '9700.000', paidOut: '2400.000', balance: '7300.000', toReceive: '7000.000', toPay: '2500.000', wageAdvances: '0.000',
      other: { received: '700.000', paidOut: '900.000' } });
    expect((await boss.get(`/projects/${project}/money`).expect(200)).body).toMatchObject({ received: '9000.000', toReceive: '7000.000' });
  });

  it('lets money received without naming a work pay for work that is done', async () => {
    await boss.post(`/projects/${project}/payments`, { date: today, amount: '2000' }).expect(201);
    expect(await works()).toMatchObject({ unassigned: '2000.000' });
    expect((await finance()).toReceive).toBe('5000.000');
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

describe('one status for a whole piece of work', () => {
  let at: string, id: string;
  const set = (status: string) => rival.post(`${at}/${id}/status`, { status, date: today });
  const item = async () => (await rival.get(at).expect(200)).body.items[0];

  beforeAll(async () => {
    // The other company's owner: earlier tests change the first owner's password.
    const other = (await rival.post('/projects', { reference: 'W-2', name: 'Annex' }).expect(201)).body.id;
    at = `/projects/${other}/works`;
    id = (await rival.post(at, { name: 'Roof', date: today, supplement: false, quantity: '40', price: '50' }).expect(201)).body.id;
  });

  it('marks it done or not done while nothing was paid', async () => {
    await set('executedUnpaid').expect(204);
    expect(await item()).toMatchObject({ executed: '40', executedUnpaid: '2000.000' });
    await set('notExecuted').expect(204);
    expect(await item()).toMatchObject({ executed: '0', notExecuted: '2000.000' });
  });

  it('records what is still owed when it is paid, once', async () => {
    await set('advance').expect(204);
    expect(await item()).toMatchObject({ advance: '2000.000', outstanding: '0.000' });
    await set('executedPaid').expect(204);
    expect(await item()).toMatchObject({ executedPaid: '2000.000', outstanding: '0.000' });
  });

  it('does not forget money received', async () => {
    await set('executedUnpaid').expect(409);
    await set('notExecuted').expect(409);
    expect(await item()).toMatchObject({ executedPaid: '2000.000' });
  });

  it('refuses a status that does not exist', async () => {
    await set('done').expect(400);
  });
});
