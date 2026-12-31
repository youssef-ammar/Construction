import { todayIn } from '../src/common/dates';
import { startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;

const today = todayIn('UTC');
let h: Harness;
let boss: Session, neighbour: Session;

beforeAll(async () => {
  h = await startHarness();
  for (const [name, email] of [['spendco', 'boss@spend.test'], ['otherco', 'boss@other-spend.test']] as const) {
    await (await h.company(name)).user(email, 'company_owner');
  }
  boss = await h.login('boss@spend.test');
  neighbour = await h.login('boss@other-spend.test');
});

afterAll(() => h.stop());

it('lists what was spent with its supplier, project, category and work', async () => {
  const project = (await boss.post('/projects', { reference: 'S-1', name: 'Villa' }).expect(201)).body.id;
  const supplier = (await boss.post('/suppliers', { kind: 'MATERIALS', name: 'Steel' }).expect(201)).body.id;
  await boss.post(`/projects/${project}/expenses`, { date: today, amount: '100', category: 'MATERIALS', supplierId: supplier }).expect(201);
  await boss.post('/finance/expenses', { date: today, amount: '20', category: 'OTHER', payee: 'Office' }).expect(201);

  const { lines } = (await boss.get('/finance/spending').expect(200)).body;
  expect(lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ amount: '100.000', supplier: 'Steel', project: 'Villa', category: 'MATERIALS', work: null }),
    expect.objectContaining({ amount: '20.000', supplier: 'Office', project: null }),
  ]));
  expect(lines).toHaveLength(2);
  expect((await neighbour.get('/finance/spending').expect(200)).body.lines).toEqual([]);
});
