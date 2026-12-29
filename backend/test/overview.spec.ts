import { addDays, todayIn } from '../src/common/dates';
import { startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;

const today = todayIn('UTC');
const day = (n: number) => addDays(today, n);
let h: Harness;
let boss: Session, accountant: Session, pm: Session, rival: Session;
let villa: string, worker: string;

beforeAll(async () => {
  h = await startHarness();
  const company = await h.company('viewco');
  await company.user('boss@view.test', 'company_owner');
  await company.user('books@view.test', 'accountant');
  const pmId = await company.user('pm@view.test');
  await (await h.company('rivalview')).user('boss@rivalview.test', 'company_owner');
  boss = await h.login('boss@view.test');
  accountant = await h.login('books@view.test');
  rival = await h.login('boss@rivalview.test');
  villa = (await boss.post('/projects', { reference: 'V-1', name: 'Villa' }).expect(201)).body.id;
  await boss.post(`/projects/${villa}/members`, { userId: pmId, roleId: company.roles.project_manager }).expect(204);
  pm = await h.login('pm@view.test');

  const spend = (body: object) => boss.post(`/projects/${villa}/expenses`, { date: day(-1), ...body }).expect(201);
  await spend({ amount: '1000', category: 'MATERIALS', payee: 'Cement Co', paidAmount: '600', dueDate: day(-3) });
  await spend({ amount: '500', category: 'SUBCONTRACTOR', payee: 'Ali', service: 'Plumbing', paidAmount: '500' });
  await spend({ amount: '80', category: 'TRANSPORT', payee: 'Truck', dueDate: day(5) });
  await spend({ amount: '70', category: 'OTHER', payee: 'Far away', dueDate: day(20) });
  await boss.post('/finance/expenses', { date: day(-40), amount: '300', category: 'OTHER', paidAmount: '300' }).expect(201);
  await boss.post(`/projects/${villa}/payments`, { date: day(-1), amount: '4000' }).expect(201);
  await boss.post('/finance/payments', { date: day(-1), amount: '250', category: 'OTHER_REVENUE' }).expect(201);

  worker = (await boss.post('/employees', { reference: 'E-1', firstName: 'Mo', lastName: 'Mason' }).expect(201)).body.id;
  await boss.post(`/projects/${villa}/employees`, { employeeId: worker });
  await boss.put(`/projects/${villa}/attendance`, { date: day(-2), entries: [{ employeeId: worker, status: 'PRESENT', hours: 5, overtimeHours: 0 }] }).expect(204);
});
afterAll(() => h?.stop());

const view = async (query = `?from=${day(-7)}&to=${today}`) => (await boss.get(`/dashboard/overview${query}`).expect(200)).body;

describe('pay by the hour', () => {
  it('prices the hours worked', async () => {
    await boss.post(`/payroll/${worker}/rates`, { hourlyRate: '6.255', effectiveFrom: day(-10) }).expect(204);
    const w = (await boss.get(`/payroll/${worker}`).expect(200)).body;
    expect(w).toMatchObject({ hourlyRate: '6.255', dailyRate: '50.040', hoursTotal: 5, earned: '31.275' });
    expect(w.byRate[0]).toMatchObject({ hourlyRate: '6.255', hours: 5 });
    await boss.post(`/payroll/${worker}/rates`, { effectiveFrom: today }).expect(400);
  });
});

describe('the overview', () => {
  it('shows what came in and went out in the period, by source and by kind', async () => {
    await boss.post(`/payroll/${worker}/payments`, { date: day(-1), amount: '20' }).expect(201);
    const v = await view();
    expect(v.in).toEqual({ total: '4250.000', projects: [{ id: villa, name: 'Villa', total: '4000.000' }], other: '250.000' });
    expect(v.out).toEqual({ total: '1120.000', kinds: [
      { kind: 'SUPPLIERS', total: '600.000' }, { kind: 'SUBCONTRACTORS', total: '500.000' }, { kind: 'EMPLOYEES', total: '20.000' }, { kind: 'OTHER', total: '0.000' },
    ] });
    expect(v.balance).toBe('3130.000');
  });

  it('follows the dates, both ends included', async () => {
    expect(await view(`?from=${day(-40)}&to=${day(-40)}`)).toMatchObject({ in: { total: '0.000' }, out: { total: '300.000' }, balance: '-300.000' });
    expect((await view(`?from=${day(-40)}&to=${today}`)).out.total).toBe('1420.000');
    await boss.get(`/dashboard/overview?from=${today}&to=${day(-1)}`).expect(400);
    await boss.get('/dashboard/overview?from=yesterday').expect(400);
    await boss.get('/dashboard/overview').expect(200);
  });

  it('puts late payments first, then work to be paid for, then what is due this week', async () => {
    const work = (await boss.post(`/projects/${villa}/works`, { name: 'Walls', date: today, price: '5000', supplement: false }).expect(201)).body.id;
    await boss.post(`/projects/${villa}/works/${work}/status`, { status: 'executedUnpaid' }).expect(204);
    const { urgent, more } = await view();
    expect(urgent.filter((u: { kind: string }) => u.kind !== 'WAGES')).toEqual([
      { kind: 'PAY', label: 'Cement Co', amount: '400.000', date: day(-3), late: true, projectId: villa },
      { kind: 'COLLECT', label: 'Villa', amount: '1000.000', date: null, late: false, projectId: villa },
      { kind: 'PAY', label: 'Truck', amount: '80.000', date: day(5), late: false, projectId: villa },
    ]);
    expect(more).toBe(0);
  });

  it('counts a bill covered by a cheque once', async () => {
    const bill = (await boss.get(`/projects/${villa}/expenses?search=Truck`).expect(200)).body.items[0].id;
    await boss.post('/treasury/dues', { direction: 'PAY', kind: 'CHEQUE', party: 'Truck', amount: '80', dueDate: day(6), expenseId: bill }).expect(204);
    const trucks = (await view()).urgent.filter((u: { label: string }) => u.label === 'Truck');
    expect(trucks).toEqual([expect.objectContaining({ amount: '80.000', date: day(6) })]);
  });

  it('tells about wages only to people who may see them, and nothing to project roles or other companies', async () => {
    await boss.put(`/payroll/${worker}/schedule`, { frequency: 'DAILY', payDay: 1 }).expect(204);
    expect((await view()).urgent[0]).toMatchObject({ kind: 'WAGES', amount: '11.275' });
    const books = (await accountant.get('/dashboard/overview').expect(200)).body;
    expect(books.urgent.some((u: { kind: string }) => u.kind === 'WAGES')).toBe(false);
    await pm.get('/dashboard/overview').expect(403);
    expect((await rival.get('/dashboard/overview').expect(200)).body).toMatchObject({ in: { total: '0.000' }, urgent: [] });
  });

  it('finds a subcontractor by service', async () => {
    const found = (await boss.get(`/projects/${villa}/expenses?search=plumb&category=SUBCONTRACTOR`).expect(200)).body;
    expect(found.items).toEqual([expect.objectContaining({ payee: 'Ali', service: 'Plumbing' })]);
  });
});
