import { CLEARED, replaceWithExample } from '../src/cli/example';
import { todayIn } from '../src/common/dates';
import { startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;
let h: Harness;
let boss: Session, neighbour: Session;
let mine: string, theirs: string;

/** What survives: who can sign in, what they may do, and what was done. */
const KEPT = ['audit_logs', 'departments', 'password_reset_tokens', 'permission_overrides', 'push_subscriptions', 'refresh_tokens', 'role_permissions', 'roles', 'security_events', 'sessions', 'user_roles', 'users'];
const today = todayIn('UTC');
const count = async (table: string, company: string) =>
  (await h.owner.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}" WHERE company_id = '${company}'`))[0]!.n;

beforeAll(async () => {
  h = await startHarness();
  const setUp = async (name: string, email: string) => {
    const company = await h.company(name);
    await company.user(email, 'company_owner');
    const session = await h.login(email);
    const project = (await session.post('/projects', { reference: 'OLD', name: 'Old project' }).expect(201)).body.id;
    const supplier = (await session.post('/suppliers', { kind: 'MATERIALS', name: 'Old supplier' }).expect(201)).body.id;
    await session.post(`/projects/${project}/expenses`, { date: today, amount: '10', category: 'MATERIALS', supplierId: supplier, paidAmount: '10' }).expect(201);
    await session.post('/treasury/dues', { direction: 'PAY', kind: 'TRAITE', party: 'Old', amount: '5', dueDate: today }).expect(204);
    return { id: company.id, session };
  };
  ({ id: mine, session: boss } = await setUp('Example Co', 'boss@example.test'));
  ({ id: theirs, session: neighbour } = await setUp('Neighbour', 'boss@neighbour.test'));
});
afterAll(() => h?.stop());

it('knows what to do with every table that belongs to a company', async () => {
  const tables = await h.owner.$queryRaw<{ table_name: string }[]>`SELECT table_name::text FROM information_schema.columns WHERE column_name = 'company_id' AND table_schema = 'public'`;
  expect(tables.map((t) => t.table_name).sort()).toEqual([...CLEARED, ...KEPT].sort());
});

it('does nothing unless the name matches exactly one company', async () => {
  expect(await replaceWithExample(h.owner, 'Example')).toContain('Nothing was changed');
  expect((await boss.get('/projects').expect(200)).body.items[0].name).toBe('Old project');
});

it('replaces one company and leaves the others alone', async () => {
  expect(await replaceWithExample(h.owner, ' example co ')).toContain('was emptied');
  // Still signed in, with only the example to see.
  const projects = (await boss.get('/projects').expect(200)).body.items;
  expect(projects.map((p: { name: string }) => p.name)).toEqual(['Villa Hammamet']);
  const id = projects[0].id as string;
  expect((await boss.get('/suppliers').expect(200)).body.items.map((s: { name: string }) => s.name)).not.toContain('Old supplier');

  const works = (await boss.get(`/projects/${id}/works`).expect(200)).body;
  expect(works.contract.total).toBe(works.contractValue);
  for (const part of ['executedPaid', 'executedUnpaid', 'notExecuted', 'advance']) expect(Number(works.all[part])).toBeGreaterThan(0);
  const finance = (await boss.get('/finance/summary').expect(200)).body;
  expect(finance.wageAdvances).toBe('0.000');
  expect(Number(finance.balance)).toBeGreaterThan(0);
  const cash = (await boss.get('/treasury').expect(200)).body;
  expect(cash.available).toBe(finance.balance);
  const kinds = (await boss.get('/dashboard/overview').expect(200)).body.urgent.map((u: { kind: string }) => u.kind);
  expect(kinds).toEqual(expect.arrayContaining(['WAGES', 'PAY', 'COLLECT']));
  expect((await boss.get('/payroll').expect(200)).body.workers).toHaveLength(5);
  expect((await boss.get(`/projects/${id}/tasks`).expect(200)).body).toHaveLength(10);
  expect((await boss.get(`/projects/${id}/reports`).expect(200)).body.total).toBe(2);
  expect((await boss.get('/clients').expect(200)).body).toHaveLength(2);

  expect((await neighbour.get('/projects').expect(200)).body.items[0].name).toBe('Old project');
  expect((await neighbour.get('/suppliers').expect(200)).body.items[0]).toMatchObject({ name: 'Old supplier', total: '10.000' });
  expect(await count('money_dues', theirs)).toBe(1);
});

it('never runs twice, so work entered afterwards is safe', async () => {
  await boss.post('/projects', { reference: 'NEW', name: 'Real work' }).expect(201);
  expect(await replaceWithExample(h.owner, 'Example Co')).toContain('already done');
  expect(await count('projects', mine)).toBe(2);
});
