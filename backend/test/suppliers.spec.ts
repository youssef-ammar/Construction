import { addDays, todayIn } from '../src/common/dates';
import { startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;

const today = todayIn('UTC');
let h: Harness;
let boss: Session, pm: Session, books: Session, worker: Session, rival: Session;
let villa: string, shop: string, cement: string, plumber: string;

beforeAll(async () => {
  h = await startHarness();
  const company = await h.company('supplyco');
  await company.user('boss@supply.test', 'company_owner');
  await company.user('books@supply.test', 'accountant');
  const pmId = await company.user('pm@supply.test');
  const workerId = await company.user('worker@supply.test');
  await (await h.company('rivalsupply')).user('boss@rivalsupply.test', 'company_owner');
  [boss, books, rival] = [await h.login('boss@supply.test'), await h.login('books@supply.test'), await h.login('boss@rivalsupply.test')];
  villa = (await boss.post('/projects', { reference: 'S-1', name: 'Villa' }).expect(201)).body.id;
  shop = (await boss.post('/projects', { reference: 'S-2', name: 'Shop' }).expect(201)).body.id;
  await boss.post(`/projects/${villa}/members`, { userId: pmId, roleId: company.roles.project_manager }).expect(204);
  await boss.post(`/projects/${villa}/members`, { userId: workerId, roleId: company.roles.worker }).expect(204);
  [pm, worker] = [await h.login('pm@supply.test'), await h.login('worker@supply.test')];
});
afterAll(() => h?.stop());

const spend = (project: string, body: object) => boss.post(`/projects/${project}/expenses`, { date: today, ...body });
const list = async (as = boss, query = '') => (await as.get(`/suppliers${query}`).expect(200)).body.items as { name: string; total: string }[];

describe('the list of suppliers', () => {
  it('holds suppliers and subcontractors, each name once', async () => {
    cement = (await boss.post('/suppliers', { kind: 'MATERIALS', name: 'Cement Co', phone: '71 000 000' }).expect(201)).body.id;
    plumber = (await books.post('/suppliers', { kind: 'SUBCONTRACTOR', name: 'Ali', service: 'Plumbing' }).expect(201)).body.id;
    await boss.post('/suppliers', { kind: 'MATERIALS', name: ' cement co ' }).expect(409);
    await boss.post('/suppliers', { kind: 'OTHER', name: 'Landlord' }).expect(400);
    expect((await list()).map((s) => s.name)).toEqual(['Ali', 'Cement Co']);
  });

  it('fills in the name and the service on an expense', async () => {
    await spend(villa, { amount: '1000', category: 'MATERIALS', supplierId: cement, paidAmount: '400' }).expect(201);
    await spend(shop, { amount: '500', category: 'MATERIALS', supplierId: cement, paidAmount: '500', date: addDays(today, -60) }).expect(201);
    await spend(villa, { amount: '300', category: 'SUBCONTRACTOR', supplierId: plumber }).expect(201);
    await spend(villa, { amount: '1', category: 'MATERIALS', supplierId: plumber }).expect(400);
    await spend(villa, { amount: '1', category: 'OTHER', supplierId: cement }).expect(400);
    const items = (await boss.get(`/projects/${villa}/expenses`).expect(200)).body.items;
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ supplierId: cement, payee: 'Cement Co' }), expect.objectContaining({ supplierId: plumber, payee: 'Ali', service: 'Plumbing' }),
    ]));
  });

  it('says how much was worked with each one, in total and in a period', async () => {
    expect(await list()).toEqual([
      expect.objectContaining({ name: 'Cement Co', count: 2, total: '1500.000', paid: '900.000', outstanding: '600.000' }),
      expect.objectContaining({ name: 'Ali', count: 1, total: '300.000', paid: '0.000', outstanding: '300.000' }),
    ]);
    expect((await list(boss, `?from=${addDays(today, -7)}&to=${today}`))[0]).toMatchObject({ total: '1000.000' });
    const one = (await boss.get(`/suppliers/${cement}`).expect(200)).body;
    expect(one.projects).toEqual([{ id: villa, name: 'Villa', total: '1000.000' }, { id: shop, name: 'Shop', total: '500.000' }]);
    expect(one.expenses[0]).toMatchObject({ project: 'Villa', status: 'PARTIAL', outstanding: '600.000' });
  });

  it('leaves cancelled expenses out', async () => {
    const id = (await spend(villa, { amount: '77', category: 'MATERIALS', supplierId: cement }).expect(201)).body.id;
    await boss.post(`/projects/${villa}/expenses/${id}/cancel`, { reason: 'mistake' }).expect(204);
    expect((await list())[0]).toMatchObject({ total: '1500.000' });
  });

  it('renames someone everywhere', async () => {
    await boss.patch(`/suppliers/${cement}`, { name: 'Cement & Sons' }).expect(200);
    expect((await boss.get(`/projects/${shop}/expenses`).expect(200)).body.items[0].payee).toBe('Cement & Sons');
  });

  it('keeps the history of someone removed, and brings them back', async () => {
    const unused = (await boss.post('/suppliers', { kind: 'MATERIALS', name: 'Never used' }).expect(201)).body.id;
    await boss.delete(`/suppliers/${unused}`).expect(204);
    await boss.get(`/suppliers/${unused}`).expect(404);
    await boss.delete(`/suppliers/${plumber}`).expect(204);
    expect((await list()).find((s) => s.name === 'Ali')).toMatchObject({ archived: true, total: '300.000' });
    const back = (await boss.post('/suppliers', { kind: 'SUBCONTRACTOR', name: 'ALI', service: 'Plumbing' }).expect(201)).body;
    expect(back).toMatchObject({ id: plumber, archived: false });
  });

  it('shows a project manager only their project, and nothing to workers or other companies', async () => {
    expect((await list(pm)).find((s) => s.name === 'Cement & Sons')).toMatchObject({ total: '1000.000' });
    await pm.post('/suppliers', { kind: 'MATERIALS', name: 'From the site' }).expect(201);
    await books.delete(`/suppliers/${cement}`).expect(403);
    await worker.get('/suppliers').expect(403);
    await worker.post('/suppliers', { kind: 'MATERIALS', name: 'Nope' }).expect(403);
    expect(await list(rival)).toEqual([]);
    await rival.get(`/suppliers/${cement}`).expect(404);
    const theirs = (await rival.post('/projects', { reference: 'X', name: 'Theirs' }).expect(201)).body.id;
    await rival.post(`/projects/${theirs}/expenses`, { date: today, amount: '1', category: 'MATERIALS', supplierId: cement }).expect(400);
  });
});
