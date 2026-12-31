import { addDays, todayIn } from '../src/common/dates';
import { PushService } from '../src/modules/push/push';
import { startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;

const today = todayIn('UTC');
const noon = new Date(`${today}T12:00:00Z`);
let h: Harness;
let boss: Session, accountant: Session;
let push: PushService;
const sent: { to: string; title: string; body: string }[] = [];
const phone = (name: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh: 'key', auth: 'secret' });
/** Money notifications leave after the answer. */
const settled = () => new Promise((done) => setTimeout(done, 500));

beforeAll(async () => {
  h = await startHarness();
  const company = await h.company('pushco');
  await company.user('boss@push.test', 'company_owner');
  await company.user('money@push.test', 'accountant');
  boss = await h.login('boss@push.test');
  accountant = await h.login('money@push.test');
  push = h.app.get(PushService);
  push.transport = (async (subscription: { endpoint: string }, payload: string) => {
    sent.push({ to: subscription.endpoint.split('/').pop()!, ...JSON.parse(payload) });
  }) as unknown as PushService['transport'];
  await boss.post('/push/subscribe', phone('boss')).expect(204);
  await accountant.post('/push/subscribe', phone('money')).expect(204);
});

afterAll(() => h.stop());

beforeEach(() => sent.splice(0));

it('gives the same key every time and refuses addresses that are not push services', async () => {
  const first = (await boss.get('/push').expect(200)).body;
  expect(first).toMatchObject({ traites: true, money: true });
  expect((await accountant.get('/push').expect(200)).body.publicKey).toBe(first.publicKey);
  await boss.post('/push/subscribe', { ...phone('x'), endpoint: 'https://localhost/x' }).expect(400);
});

it('reminds of the traites once a day', async () => {
  const due = (party: string, days: number) => ({ direction: 'PAY', kind: 'TRAITE', party, amount: '120', dueDate: addDays(today, days) });
  for (const [party, days] of [['In a week', 7], ['Tomorrow', 1], ['Not yet', 3]] as const) await boss.post('/treasury/dues', due(party, days)).expect(204);

  await push.remind(noon);
  expect(sent.map((s) => s.to).sort()).toEqual(['boss', 'money']);
  expect(sent[0]!.body).toContain('In a week');
  expect(sent[0]!.body).toContain('Tomorrow');
  expect(sent[0]!.body).not.toContain('Not yet');

  sent.splice(0);
  await push.remind(noon);
  expect(sent).toEqual([]);
});

it('tells the owner, and only the owner, about money somebody else recorded', async () => {
  await accountant.post('/treasury/dues', { direction: 'PAY', kind: 'TRAITE', party: 'Steel', amount: '75', dueDate: today }).expect(204);
  const id = (await accountant.get('/treasury').expect(200)).body.register.find((d: { party: string }) => d.party === 'Steel').id;
  await accountant.post(`/treasury/dues/${id}/settle`, { date: today }).expect(204);
  await settled();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ to: 'boss', title: expect.stringContaining('75.000') });

  sent.splice(0);
  await boss.post(`/treasury/dues/${id}/reopen`).expect(204);
  await boss.post(`/treasury/dues/${id}/settle`, { date: today }).expect(204);
  await settled();
  expect(sent).toEqual([]);
});

it('stops when the user turns it off or the phone is removed', async () => {
  await boss.put('/push/preferences', { traites: true, money: false }).expect(204);
  await accountant.post('/finance/payments', { date: today, amount: '10' }).expect(201);
  await accountant.post('/push/unsubscribe', { endpoint: phone('money').endpoint }).expect(204);
  await settled();
  expect(sent).toEqual([]);
});
