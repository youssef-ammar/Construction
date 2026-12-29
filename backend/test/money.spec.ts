import { addDays, todayIn } from '../src/common/dates';
import { startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;

const today = todayIn('UTC');
let h: Harness;
let owner: Session, pm: Session, accountant: Session, rival: Session;
let project: string;

beforeAll(async () => {
  h = await startHarness();
  const company = await h.company('ledgerco');
  await company.user('owner@ledger.test', 'company_owner');
  await company.user('accountant@ledger.test', 'accountant');
  const pmId = await company.user('pm@ledger.test');
  const other = await h.company('rivalledger');
  await other.user('owner@rivalledger.test', 'company_owner');
  owner = await h.login('owner@ledger.test');
  accountant = await h.login('accountant@ledger.test');
  rival = await h.login('owner@rivalledger.test');
  project = (await owner.post('/projects', { reference: 'L-1', name: 'Villa', initialBudget: '20000', contractValue: '50000' }).expect(201)).body.id;
  await owner.post(`/projects/${project}/members`, { userId: pmId, roleId: company.roles.project_manager }).expect(204);
  pm = await h.login('pm@ledger.test');
});
afterAll(() => h?.stop());

const money = async () => (await owner.get(`/projects/${project}/money`).expect(200)).body;
const company = async () => (await owner.get('/finance/summary').expect(200)).body;
const first = async (path: string) => (await owner.get(path).expect(200)).body.items[0];

describe('bills and partial payments', () => {
  let bill: string;
  const pay = (amount: string, extra: object = {}) => accountant.post(`/projects/${project}/payments`, { date: today, amount, expenseId: bill, ...extra });

  it('counts only what was paid as money out (10 000 billed, 4 000 paid)', async () => {
    bill = (await owner.post(`/projects/${project}/expenses`, { date: today, amount: '10000', category: 'MATERIALS', payee: 'Cement Co', number: 'F-7' }).expect(201)).body.id;
    expect(await money()).toMatchObject({ spent: '10000.000', paidOut: '0.000', toPay: '10000.000' });
    await pay('4000', { method: 'TRANSFER', reference: 'VIR-1' }).expect(201);
    expect(await money()).toMatchObject({ spent: '10000.000', remaining: '10000.000', paidOut: '4000.000', toPay: '6000.000', cashBalance: '-4000.000' });
    expect(await first(`/projects/${project}/expenses`)).toMatchObject({ paid: '4000.000', outstanding: '6000.000', status: 'PARTIAL' });
  });

  it('refuses to pay more than is owed, even with two payments at once', async () => {
    await pay('6000.001').expect(409);
    const both = await Promise.all([pay('4000'), pay('4000')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await money()).toPay).toBe('2000.000');
  });

  it('will not shrink a bill below what was paid, and protects its payments from a project manager', async () => {
    await owner.patch(`/projects/${project}/expenses/${bill}`, { date: today, amount: '7999', category: 'MATERIALS' }).expect(409);
    await pm.post(`/projects/${project}/expenses/${bill}/cancel`, { reason: 'mistake' }).expect(403);
  });

  it('lets a project manager record and undo a purchase paid on the spot', async () => {
    const id = (await pm.post(`/projects/${project}/expenses`, { date: today, amount: '50', category: 'OTHER', paidAmount: '50' }).expect(201)).body.id;
    await pm.post(`/projects/${project}/payments`, { date: today, amount: '1', expenseId: id }).expect(403);
    await pm.post(`/projects/${project}/expenses/${id}/cancel`, { reason: 'returned' }).expect(204);
    expect((await money()).paidOut).toBe('8000.000');
  });
});

describe('client invoices', () => {
  let invoice: string;

  it('are not money until paid', async () => {
    invoice = (await accountant.post(`/projects/${project}/invoices`, { party: 'Mr Client', number: 'INV-1', date: today, amount: '30000', dueDate: addDays(today, 30) }).expect(201)).body.id;
    expect(await money()).toMatchObject({ received: '0.000', toReceive: '30000.000', notInvoiced: '20000.000' });
    await accountant.post(`/projects/${project}/payments`, { date: today, amount: '12000', invoiceId: invoice, method: 'CHEQUE' }).expect(201);
    expect(await money()).toMatchObject({ received: '12000.000', toReceive: '18000.000', cashBalance: '4000.000' });
    expect(await first(`/projects/${project}/invoices`)).toMatchObject({ status: 'PARTIAL', paid: '12000.000' });
  });

  it('keeps money received when someone tries to cancel the invoice', async () => {
    await owner.post(`/projects/${project}/invoices/${invoice}/cancel`, { reason: 'wrong' }).expect(409);
    const payment = (await owner.get(`/projects/${project}/payments`)).body.items.find((p: { party: string }) => p.party === 'Mr Client').id;
    const proof = await h.http().post(`/api/v1/projects/${project}/payments/${payment}/attachments`)
      .auth(owner.token, { type: 'bearer' }).attach('file', Buffer.from('%PDF-1.4'), 'proof.pdf').expect(201);
    await owner.get(`/projects/${project}/payments/${payment}/attachments/${proof.body.id}`).expect(200);
  });
});

describe('the company as a whole', () => {
  it('keeps general costs out of projects and adds everything up once', async () => {
    const rent = (await accountant.post('/finance/expenses', { date: today, amount: '900', category: 'OTHER', payee: 'Landlord' }).expect(201)).body.id;
    await accountant.post('/finance/payments', { date: today, amount: '400', expenseId: rent }).expect(201);
    await accountant.post('/finance/payments', { date: today, amount: '5000', category: 'FINANCING', party: 'Bank' }).expect(201);
    expect(await company()).toMatchObject({ received: '17000.000', paidOut: '8400.000', balance: '8600.000', toPay: '2500.000', toReceive: '18000.000', general: '900.000' });
    expect((await money()).spent).toBe('10000.000');
    // A project's bill cannot be paid through the company, nor the other way round.
    await accountant.post(`/projects/${project}/payments`, { date: today, amount: '1', expenseId: rent }).expect(404);
  });

  it('is closed to project roles and other companies', async () => {
    await pm.get('/finance/summary').expect(403);
    await pm.get('/finance/expenses').expect(403);
    await pm.post('/finance/payments', { date: today, amount: '1' }).expect(403);
    expect((await rival.get('/finance/summary').expect(200)).body).toMatchObject({ received: '0.000', toPay: '0.000' });
    expect((await rival.get('/finance/expenses').expect(200)).body.total).toBe(0);
    await rival.get(`/projects/${project}/invoices`).expect(404);
  });
});

describe('cheques and traites on a bill', () => {
  it('pay the bill when settled and undo it when reopened', async () => {
    const bill = await first(`/projects/${project}/expenses?search=F-7`);
    const due = { direction: 'PAY', kind: 'TRAITE', party: 'Cement Co', dueDate: addDays(today, 10), expenseId: bill.id };
    await accountant.post('/treasury/dues', { ...due, amount: '2001' }).expect(409);
    await accountant.post('/treasury/dues', { ...due, amount: '2000' }).expect(204);
    const id = (await accountant.get('/treasury')).body.events.find((e: { due?: { party: string } }) => e.due?.party === 'Cement Co').due.id;
    await accountant.post(`/treasury/dues/${id}/settle`, { date: today }).expect(204);
    expect(await first(`/projects/${project}/expenses?search=F-7`)).toMatchObject({ status: 'PAID', outstanding: '0.000' });
    const payment = (await owner.get(`/projects/${project}/payments`)).body.items.find((p: { fromDue: boolean }) => p.fromDue).id;
    await owner.post(`/projects/${project}/payments/${payment}/cancel`, { reason: 'no' }).expect(409);
    await owner.post(`/projects/${project}/expenses/${bill.id}/cancel`, { reason: 'no' }).expect(409);
    await accountant.post(`/treasury/dues/${id}/reopen`, {}).expect(204);
    expect((await money()).toPay).toBe('2000.000');
  });
});

describe('money records', () => {
  it('cannot be deleted or written to the old tables by the application role', async () => {
    const app = new (require('@prisma/client').PrismaClient)({ datasourceUrl: process.env.TEST_OWNER_URL!.replace('postgres:postgres@', 'erp_app:erp_app@') });
    try {
      for (const sql of ['DELETE FROM payments', 'DELETE FROM client_invoices', 'INSERT INTO client_payments DEFAULT VALUES', 'DELETE FROM wage_payments']) {
        await expect(app.$executeRawUnsafe(sql)).rejects.toThrow(/permission denied/);
      }
    } finally {
      await app.$disconnect();
    }
  });
});
