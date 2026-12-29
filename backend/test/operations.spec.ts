import { addDays, fromDay, todayIn } from '../src/common/dates';
import { startHarness } from './support/harness';

type Harness = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<Harness['login']>>;

const today = todayIn('UTC');
const monday = addDays(today, -((fromDay(today).getUTCDay() + 6) % 7));

let h: Harness;
let boss: Session, pm: Session, supervisor: Session, worker: Session, hr: Session;
const id: Record<string, string> = {};
let project: string;

beforeAll(async () => {
  h = await startHarness();
  const company = await h.company('buildco');
  id.boss = await company.user('boss@ops.test', 'company_owner');
  id.hr = await company.user('hr@ops.test', 'hr_manager');
  id.pm = await company.user('pm@ops.test');
  id.supervisor = await company.user('supervisor@ops.test');
  id.worker = await company.user('worker@ops.test');
  id.stranger = await company.user('stranger@ops.test');
  boss = await h.login('boss@ops.test');
  hr = await h.login('hr@ops.test');

  project = (await boss.post('/projects', { reference: 'OP-1', name: 'Bridge', initialBudget: '5000' }).expect(201)).body.id;
  id.other = (await boss.post('/projects', { reference: 'OP-2', name: 'Tunnel' }).expect(201)).body.id;
  for (const [user, role] of [['pm', 'project_manager'], ['supervisor', 'site_supervisor'], ['worker', 'worker']] as const) {
    await boss.post(`/projects/${project}/members`, { userId: id[user], roleId: company.roles[role] }).expect(204);
  }
  pm = await h.login('pm@ops.test');
  supervisor = await h.login('supervisor@ops.test');
  worker = await h.login('worker@ops.test');

  id.emp = (await hr.post('/employees', { reference: 'E1', firstName: 'Will', lastName: 'Worker', userId: id.worker, address: '1 Secret Road' }).expect(201)).body.id;
  id.emp2 = (await hr.post('/employees', { reference: 'E2', firstName: 'Olga', lastName: 'Other' }).expect(201)).body.id;
  await hr.put(`/employees/${id.emp}/compensation`, { monthlySalary: '2000.00', hourlyRate: '10.10', overtimeMultiplier: 1.5 }).expect(204);
  await pm.post(`/projects/${project}/employees`, { employeeId: id.emp }).expect(204);
});

afterAll(() => h?.stop());

describe('phases and progress', () => {
  it('counts only measurements approved by someone else', async () => {
    const a = (await pm.post(`/projects/${project}/phases`, { name: 'Foundations', weight: 1, budget: '1000' }).expect(201)).body.id;
    await pm.post(`/projects/${project}/phases`, { name: 'Structure', weight: 3 }).expect(201);
    id.phase = a;
    await supervisor.post(`/projects/${project}/phases/${a}/measurements`, { progress: 80 }).expect(201);
    await supervisor.post(`/projects/${project}/phases/${a}/measurements`, { progress: 90 }).expect(409);
    let plan = (await pm.get(`/projects/${project}/plan`).expect(200)).body;
    expect(plan.progress).toBe(0);
    const measurement = plan.phases[0].pending[0].id;
    await supervisor.post(`/projects/${project}/measurements/${measurement}/decision`, { approve: true }).expect(403);
    await pm.post(`/projects/${project}/measurements/${measurement}/decision`, { approve: false }).expect(400);
    await pm.post(`/projects/${project}/measurements/${measurement}/decision`, { approve: true }).expect(200);
    await pm.post(`/projects/${project}/measurements/${measurement}/decision`, { approve: true }).expect(409);
    plan = (await pm.get(`/projects/${project}/plan`)).body;
    expect(plan.progress).toBe(20);
    expect(plan.phases[0].budget).toBe('1000.000');
    expect((await worker.get(`/projects/${project}/plan`)).body.phases[0]).not.toHaveProperty('budget');
  });
});

describe('tasks', () => {
  const create = async (title: string, extra: object = {}) =>
    (await supervisor.post(`/projects/${project}/tasks`, { title, ...extra }).expect(201)).body;
  const state = (s: Session, task: string, body: object) => s.post(`/projects/${project}/tasks/${task}/state`, body);

  it('shows workers only their own tasks', async () => {
    id.mine = (await create('Pour concrete', { assigneeIds: [id.worker], dueDate: addDays(today, -1), phaseId: id.phase })).id;
    id.hidden = (await create('Order steel')).id;
    const list = (await worker.get(`/projects/${project}/tasks`).expect(200)).body;
    expect(list.map((t: { id: string }) => t.id)).toEqual([id.mine]);
    await worker.get(`/projects/${project}/tasks/${id.hidden}`).expect(404);
    await worker.post(`/projects/${project}/tasks`, { title: 'Sneaky' }).expect(403);
    await worker.patch(`/projects/${project}/tasks/${id.mine}`, { title: 'Renamed', version: 1 }).expect(403);
  });

  it('keeps assignees inside the project and records stay in their project', async () => {
    await supervisor.post(`/projects/${project}/tasks`, { title: 'Bad assignee', assigneeIds: [id.stranger] }).expect(400);
    await boss.get(`/projects/${id.other}/tasks/${id.mine}`).expect(404);
  });

  it('enforces dependencies, loops and stale edits', async () => {
    const version = (await supervisor.get(`/projects/${project}/tasks/${id.mine}`)).body.version;
    await supervisor.patch(`/projects/${project}/tasks/${id.mine}`, { title: 'Pour concrete', version, dependencyIds: [id.hidden] }).expect(200);
    await supervisor.patch(`/projects/${project}/tasks/${id.mine}`, { title: 'Stale', version }).expect(409);
    const loop = await supervisor.patch(`/projects/${project}/tasks/${id.hidden}`, { title: 'Order steel', version: 1, dependencyIds: [id.mine] }).expect(409);
    expect(loop.body.code).toBe('DEPENDENCY_CYCLE');
    expect((await state(worker, id.mine!, { status: 'IN_PROGRESS' }).expect(409)).body.code).toBe('DEPENDENCY_OPEN');
  });

  it('follows the workflow and needs an independent approver', async () => {
    for (const status of ['IN_PROGRESS', 'PENDING_REVIEW']) await state(supervisor, id.hidden!, { status }).expect(200);
    await state(supervisor, id.hidden!, { status: 'APPROVED' }).expect(403);
    await state(pm, id.hidden!, { status: 'APPROVED' }).expect(200);
    await state(worker, id.mine!, { status: 'APPROVED' }).expect(409);
    await state(worker, id.mine!, { status: 'IN_PROGRESS', progress: 40 }).expect(200);
    await state(worker, id.mine!, { status: 'PENDING_REVIEW' }).expect(200);
    await state(worker, id.mine!, { status: 'APPROVED' }).expect(403);
    const approvals = (await pm.get('/approvals').expect(200)).body;
    expect(approvals.map((a: { id: string }) => a.id)).toContain(id.mine);
  });

  it('stores comments, history and checked attachments', async () => {
    await worker.post(`/projects/${project}/tasks/${id.mine}/comments`, { body: 'Done today' }).expect(201);
    const upload = (name: string, bytes: Buffer) =>
      h.http().post(`/api/v1/projects/${project}/tasks/${id.mine}/attachments`).auth(worker.token, { type: 'bearer' }).attach('file', bytes, name);
    await upload('x.pdf', Buffer.from('<html>')).expect(400);
    const file = await upload('plan.pdf', Buffer.from('%PDF-1.7 test')).expect(201);
    const download = await worker.get(`/projects/${project}/tasks/${id.mine}/attachments/${file.body.id}`).expect(200);
    expect(download.headers['content-disposition']).toContain('attachment');
    const detail = (await worker.get(`/projects/${project}/tasks/${id.mine}`)).body;
    expect(detail.comments).toHaveLength(1);
    expect(detail.history.length).toBeGreaterThan(2);
  });
});

describe('daily reports', () => {
  const clientKey = '7c1b8a52-3f0e-4a57-9a2b-0c6d8f1e2a11';
  const body = () => ({ reportDate: today, workersPresent: 12, workPerformed: 'Poured slab', clientKey, lines: [{ kind: 'MATERIAL', description: 'Cement', quantity: 4.5, unit: 't' }] });

  it('cannot be submitted twice for the same work', async () => {
    id.report = (await supervisor.post(`/projects/${project}/reports`, body()).expect(201)).body.id;
    const retry = await supervisor.post(`/projects/${project}/reports`, body()).expect(201);
    expect(retry.body.id).toBe(id.report);
    const second = await pm.post(`/projects/${project}/reports`, { ...body(), clientKey: '7c1b8a52-3f0e-4a57-9a2b-0c6d8f1e2a12' }).expect(409);
    expect(second.body.code).toBe('REPORT_EXISTS');
    await supervisor.post(`/projects/${project}/reports`, { ...body(), reportDate: addDays(today, 5), clientKey: '7c1b8a52-3f0e-4a57-9a2b-0c6d8f1e2a13' }).expect(400);
  });

  it('keeps the rejection reason after resubmission and locks approved reports', async () => {
    const url = `/projects/${project}/reports/${id.report}`;
    await supervisor.post(`${url}/submit`).expect(200);
    await supervisor.patch(url, { ...body(), clientKey: undefined, version: 2 }).expect(409);
    await supervisor.post(`${url}/decision`, { approve: true }).expect(403);
    await pm.post(`${url}/decision`, { approve: false, reason: 'Photos missing' }).expect(200);
    await supervisor.post(`${url}/submit`).expect(200);
    await pm.post(`${url}/decision`, { approve: true }).expect(200);
    await pm.post(`${url}/decision`, { approve: true }).expect(409);
    const report = (await pm.get(url).expect(200)).body;
    expect(report.status).toBe('APPROVED');
    expect(JSON.stringify(report.history)).toContain('Photos missing');
    await supervisor.post(`${url}/submit`).expect(409);
  });

  it('is not visible to workers and export is permissioned', async () => {
    await worker.get(`/projects/${project}/reports`).expect(403);
    await pm.get(`/projects/${project}/reports/${id.report}/export`).expect(200);
  });
});

describe('workforce and pay', () => {
  it('never shows salary or HR data to site roles', async () => {
    await supervisor.get(`/employees/${id.emp}/compensation`).expect(403);
    await pm.get(`/employees/${id.emp}/compensation`).expect(403);
    const list = (await supervisor.get('/employees').expect(200)).body.items;
    expect(list.map((e: { id: string }) => e.id)).toEqual([id.emp]);
    const detail = (await supervisor.get(`/employees/${id.emp}`).expect(200)).body;
    expect(detail).not.toHaveProperty('address');
    expect(JSON.stringify([list, detail])).not.toMatch(/salary|hourlyRate|10\.10/i);
    await supervisor.get(`/employees/${id.emp2}`).expect(404);
    await worker.get('/employees').expect(403);
    const log = await boss.get('/audit-logs?search=compensation').expect(200);
    expect(JSON.stringify(log.body)).not.toContain('10.10');
  });

  it('records check-in and supervisor attendance', async () => {
    await worker.post('/me/check-in', { projectId: id.other }).expect(403);
    await worker.post('/me/check-in', { projectId: project }).expect(204);
    await worker.post('/me/check-in', { projectId: project }).expect(409);
    await worker.post('/me/check-out').expect(204);
    await worker.post('/me/check-out').expect(409);
    const entry = { employeeId: id.emp, status: 'PRESENT', hours: 9, overtimeHours: 1 };
    // The record exists, and a supervisor may correct it.
    await supervisor.put(`/projects/${project}/attendance`, { date: today, entries: [entry] }).expect(204);
    await supervisor.put(`/projects/${project}/attendance`, { date: today, entries: [{ ...entry, employeeId: id.emp2 }] }).expect(400);
    await worker.put(`/projects/${project}/attendance`, { date: today, entries: [entry] }).expect(403);
    const sheet = (await supervisor.get(`/projects/${project}/attendance?date=${today}`).expect(200)).body;
    expect(sheet.rows[0].record.hours).toBe(9);
  });

  it('runs leave requests without self-approval or overlap', async () => {
    const leave = { type: 'ANNUAL', startDate: addDays(today, 30), endDate: addDays(today, 32) };
    id.leave = (await worker.post('/leave-requests', leave).expect(201)).body.id;
    await worker.post('/leave-requests', leave).expect(409);
    await worker.post(`/leave-requests/${id.leave}/decision`, { approve: true }).expect(403);
    await supervisor.post(`/leave-requests/${id.leave}/decision`, { approve: true }).expect(403);
    await hr.post(`/leave-requests/${id.leave}/decision`, { approve: true }).expect(204);
    await worker.post(`/leave-requests/${id.leave}/cancel`).expect(409);
  });

  it('approves timesheets as records of hours', async () => {
    const entries = [{ projectId: project, taskId: id.mine, phaseId: id.phase, date: monday, hours: 8, overtimeHours: 2 }];
    await worker.put('/me/timesheet', { weekStart: addDays(monday, 1), entries }).expect(400);
    await worker.put('/me/timesheet', { weekStart: monday, entries: [{ ...entries[0], projectId: id.other }] }).expect(400);
    const sheet = (await worker.put('/me/timesheet', { weekStart: monday, entries }).expect(200)).body.id;
    await worker.post(`/timesheets/${sheet}/submit`).expect(204);
    await worker.put('/me/timesheet', { weekStart: monday, entries }).expect(409);
    await worker.post(`/timesheets/${sheet}/decision`, { approve: true }).expect(403);
    await pm.post(`/timesheets/${sheet}/decision`, { approve: true }).expect(204);
  });

  it('does not let HR approve or change their own record', async () => {
    const own = (await boss.post('/employees', { reference: 'HR1', firstName: 'Hana', lastName: 'Resources', userId: id.hr }).expect(201)).body.id;
    await hr.put(`/employees/${own}/compensation`, { monthlySalary: '1.00', hourlyRate: '1.00', overtimeMultiplier: 1 }).expect(403);
    await hr.patch(`/employees/${own}`, { reference: 'HR1', firstName: 'Hana', lastName: 'Resources', userId: null }).expect(403);
    const request = (await hr.post('/leave-requests', { type: 'SICK', startDate: today, endDate: today }).expect(201)).body.id;
    await hr.post(`/leave-requests/${request}/decision`, { approve: true }).expect(403);
  });
});

describe('dashboard and isolation', () => {
  it('reports only what the caller may see', async () => {
    const all = (await boss.get('/dashboard').expect(200)).body;
    expect(all.projects.total).toBe(2);
    expect(all.recent.length).toBeGreaterThan(0);
    const mine = (await worker.get('/dashboard').expect(200)).body;
    expect(mine.projects.total).toBe(1);
    expect(mine).not.toHaveProperty('approvedBudgets');
    expect(mine).not.toHaveProperty('activeEmployees');
    expect(mine).not.toHaveProperty('recent');
    expect(mine.pending).toBe(0);
  });

  it('hides operational records from other companies', async () => {
    const rivals = await h.company('rival-ops');
    await rivals.user('boss@rival-ops.test', 'company_owner');
    const rival = await h.login('boss@rival-ops.test');
    await rival.get(`/projects/${project}/tasks`).expect(404);
    await rival.get(`/employees/${id.emp}`).expect(404);
    await rival.post(`/leave-requests/${id.leave}/decision`, { approve: true }).expect(404);
    expect((await rival.get('/employees')).body).toMatchObject({ items: [], total: 0 });
    expect((await rival.get('/dashboard')).body.projects.total).toBe(0);
  });
});

describe('remaining operations', () => {
  const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
  const upload = (s: Session, url: string) => h.http().post(`/api/v1${url}`).auth(s.token, { type: 'bearer' }).attach('file', png, 'photo.png');

  it('manages clients, sites and milestones', async () => {
    const client = (await boss.post('/clients', { name: 'City Council' }).expect(201)).body.id;
    await boss.patch(`/clients/${client}`, { name: 'City Council', phone: '123' }).expect(200);
    await boss.patch(`/projects/${project}`, { clientId: client, supervisorId: id.supervisor, projectType: 'Civil' }).expect(200);
    expect((await boss.get(`/projects/${project}`)).body.client.name).toBe('City Council');
    expect((await boss.get('/clients').expect(200)).body).toHaveLength(1);
    await worker.get('/clients').expect(403);

    const site = (await pm.post(`/projects/${project}/sites`, { name: 'North pier', latitude: 33.9, longitude: 35.5 }).expect(201)).body.id;
    await pm.patch(`/projects/${project}/sites/${site}`, { name: 'North pier', latitude: null, longitude: null }).expect(200);
    const milestone = (await pm.post(`/projects/${project}/milestones`, { name: 'Deck poured', dueDate: today }).expect(201)).body.id;
    await pm.patch(`/projects/${project}/milestones/${milestone}`, { name: 'Deck cast', dueDate: today }).expect(200);
    await pm.post(`/projects/${project}/milestones/${milestone}/state`, { completed: true }).expect(200);
    await worker.post(`/projects/${project}/milestones`, { name: 'Nope', dueDate: today }).expect(403);

    await pm.delete(`/projects/${project}/phases/${id.phase}`).expect(409);
    const spare = (await pm.post(`/projects/${project}/phases`, { name: 'Spare', weight: 1 }).expect(201)).body.id;
    await pm.patch(`/projects/${project}/phases/${spare}`, { name: 'Spare phase', weight: 2 }).expect(200);
    await pm.delete(`/projects/${project}/phases/${spare}`).expect(204);
  });

  it('manages teams, certifications, documents and assignments', async () => {
    const team = (await hr.post('/teams', { name: 'Concrete crew', projectId: project, supervisorId: id.emp, memberIds: [id.emp, id.emp2] }).expect(201)).body.id;
    await hr.patch(`/teams/${team}`, { name: 'Crew A', memberIds: [id.emp] }).expect(200);
    expect((await supervisor.get('/teams').expect(200)).body).toHaveLength(0);
    expect((await hr.get('/teams')).body[0].members).toEqual(['Will Worker']);
    await hr.delete(`/teams/${team}`).expect(204);

    const cert = (await hr.post(`/employees/${id.emp}/certifications`, { name: 'Crane licence', expiresOn: addDays(today, 300) }).expect(201)).body.id;
    await hr.delete(`/employees/${id.emp}/certifications/${cert}`).expect(204);
    const doc = await upload(hr, `/employees/${id.emp}/attachments`).expect(201);
    await hr.get(`/employees/${id.emp}/attachments/${doc.body.id}`).expect(200);
    await supervisor.get(`/employees/${id.emp}/attachments/${doc.body.id}`).expect(403);
    await hr.get('/employee-user-options').expect(200);

    expect((await pm.get(`/projects/${project}/employee-options`).expect(200)).body.length).toBeGreaterThan(0);
    await pm.post(`/projects/${project}/employees`, { employeeId: id.emp2 }).expect(204);
    expect((await supervisor.get(`/projects/${project}/employees`).expect(200)).body).toHaveLength(2);
    await pm.delete(`/projects/${project}/employees/${id.emp2}`).expect(204);
  });

  it('covers report photos, own tasks, leave cancellation and timesheet rejection', async () => {
    const report = (await supervisor.post(`/projects/${project}/reports`, { reportDate: addDays(today, -2), clientKey: '7c1b8a52-3f0e-4a57-9a2b-0c6d8f1e2a14' }).expect(201)).body.id;
    const photo = await upload(supervisor, `/projects/${project}/reports/${report}/attachments`).expect(201);
    await supervisor.get(`/projects/${project}/reports/${report}/attachments/${photo.body.id}`).expect(200);
    expect((await supervisor.get(`/projects/${project}/reports`)).body.items.length).toBe(2);

    expect((await worker.get('/me/tasks').expect(200)).body.length).toBeGreaterThan(0);
    expect((await worker.get('/me/work').expect(200)).body.employee.name).toBe('Will Worker');
    await supervisor.get(`/projects/${project}/task-options`).expect(200);

    const leave = (await worker.post('/leave-requests', { type: 'UNPAID', startDate: addDays(today, 60), endDate: addDays(today, 60) }).expect(201)).body.id;
    await worker.post(`/leave-requests/${leave}/cancel`).expect(204);
    expect((await worker.get('/leave-requests').expect(200)).body.items.length).toBeGreaterThan(1);

    const weekStart = addDays(monday, -7);
    const entries = [{ projectId: project, date: weekStart, hours: 8, overtimeHours: 0 }];
    const sheet = (await worker.put('/me/timesheet', { weekStart, entries }).expect(200)).body.id;
    await worker.post(`/timesheets/${sheet}/submit`).expect(204);
    await pm.post(`/timesheets/${sheet}/decision`, { approve: false }).expect(400);
    await pm.post(`/timesheets/${sheet}/decision`, { approve: false, reason: 'Wrong day' }).expect(204);
    await worker.put('/me/timesheet', { weekStart, entries }).expect(200);
    expect((await worker.get('/timesheets').expect(200)).body.items.length).toBe(2);
  });

  it('books time on a task to the phase of that task', async () => {
    const weekStart = addDays(monday, -14);
    const task = (await pm.post(`/projects/${project}/tasks`, { title: 'Formwork', phaseId: id.phase, assigneeIds: [(await worker.get('/auth/me')).body.id] }).expect(201)).body.id;
    await worker.put('/me/timesheet', { weekStart, entries: [{ projectId: project, taskId: task, date: weekStart, hours: 1, overtimeHours: 0 }] }).expect(200);
    const sheet = (await worker.get(`/timesheets?mine=true&weekStart=${weekStart}`)).body.items[0];
    expect(sheet.entries[0].phaseId).toBe(id.phase);
  });

  it('pages and searches long lists without widening what the caller may see', async () => {
    const all = (await worker.get('/timesheets?pageSize=100').expect(200)).body;
    const first = (await worker.get('/timesheets?pageSize=1').expect(200)).body;
    const second = (await worker.get('/timesheets?pageSize=1&page=2').expect(200)).body;
    expect([first.total, first.items.length]).toEqual([all.total, 1]);
    expect(second.items[0].id).not.toBe(first.items[0].id);

    const week = addDays(monday, -7);
    const mine = (await worker.get(`/timesheets?mine=true&weekStart=${week}`).expect(200)).body;
    expect(mine.items.map((s: { weekStart: string }) => s.weekStart)).toEqual([week]);
    expect((await pm.get(`/timesheets?mine=true&weekStart=${week}`)).body.items).toEqual([]);
    await worker.get('/timesheets?mine=maybe').expect(400);
    await worker.get('/leave-requests?pageSize=500').expect(400);

    // The supervisor may view project staff; a search must not reach beyond them.
    const visible = (await supervisor.get('/employees?pageSize=100').expect(200)).body;
    const outside = (await supervisor.get('/employees?search=zzz-nobody').expect(200)).body;
    expect(outside).toMatchObject({ items: [], total: 0 });
    const one = (await supervisor.get('/employees?search=will&pageSize=1').expect(200)).body;
    expect(one.items[0].name).toBe('Will Worker');
    expect(one.total).toBeLessThanOrEqual(visible.total);

    const found = (await supervisor.get(`/projects/${project}/reports?search=no-such-text`).expect(200)).body;
    expect(found).toMatchObject({ items: [], total: 0 });
  });
});

describe('where the money goes', () => {
  let site: string;
  let phase: string;
  let mason: string;
  const attend = (date: string, extra: object = {}) =>
    boss.put(`/projects/${site}/attendance`, { date, entries: [{ employeeId: mason, status: 'PRESENT', hours: 8, overtimeHours: 0, ...extra }] });
  const money = async () => (await boss.get(`/projects/${site}/money`).expect(200)).body;

  beforeAll(async () => {
    site = (await boss.post('/projects', { reference: 'M-1', name: 'Money site', initialBudget: '1000.000', contractValue: '5000' }).expect(201)).body.id;
    phase = (await boss.post(`/projects/${site}/phases`, { name: 'Walls', weight: 1 }).expect(201)).body.id;
    mason = (await boss.post('/employees', { reference: 'M1', firstName: 'Mo', lastName: 'Mason' }).expect(201)).body.id;
    await boss.post(`/projects/${site}/employees`, { employeeId: mason }).expect(204);
  });

  it('prices attendance once a rate is known and keeps the price of earlier days', async () => {
    await attend(addDays(today, -3), { phaseId: phase }).expect(204);
    expect(await money()).toMatchObject({ spent: '0.000', unpriced: { days: 1, employees: ['Mo Mason'] } });

    const pay = { monthlySalary: '0', hourlyRate: '0', overtimeMultiplier: 1.5 };
    await boss.put(`/employees/${mason}/compensation`, { ...pay, dailyRate: '60.000' }).expect(204);
    expect(await money()).toMatchObject({ spent: '60.000', unpriced: { days: 0 } });

    await boss.put(`/employees/${mason}/compensation`, { ...pay, dailyRate: '80.000' }).expect(204);
    await attend(addDays(today, -2), { hours: 10, overtimeHours: 2 }).expect(204); // 8 x 10 + 2 x 10 x 1.5
    expect((await money()).spent).toBe('170.000');
    await attend(addDays(today, -3), { hours: 4 }).expect(204); // half a day, still at the old rate
    expect((await money()).spent).toBe('140.000');
  });

  it('adds expenses and client payments to the millime, and cancels without deleting', async () => {
    const cement = { date: today, amount: '1234.567', category: 'MATERIALS', payee: 'Cement Co', phaseId: phase };
    const paid = { ...cement, paidAmount: cement.amount };
    const first = (await boss.post(`/projects/${site}/expenses`, paid).expect(201)).body.id;
    const extra = (await boss.post(`/projects/${site}/expenses`, { date: today, amount: '0.001', category: 'OTHER', paidAmount: '0.001' }).expect(201)).body.id;
    for (const amount of ['0', '-5', '1.2345', 'abc']) await boss.post(`/projects/${site}/expenses`, { ...cement, amount }).expect(400);
    await boss.post(`/projects/${site}/expenses`, { ...cement, date: addDays(today, 5) }).expect(400);
    await boss.post(`/projects/${site}/payments`, { date: today, amount: '2000' }).expect(201);

    let now = await money();
    expect(now).toMatchObject({ currency: 'TND', budget: '1000.000', spent: '1374.568', remaining: '-374.568', received: '2000.000', notInvoiced: '5000.000', paidOut: '1234.568', cashBalance: '765.432' });
    expect(now.byCategory).toEqual([{ category: 'MATERIALS', total: '1234.567' }, { category: 'LABOUR', total: '140.000' }, { category: 'OTHER', total: '0.001' }]);
    expect(now.byPhase).toContainEqual({ phase: 'Walls', total: '1264.567' });

    await boss.post(`/projects/${site}/expenses/${extra}/cancel`, {}).expect(400);
    await boss.post(`/projects/${site}/expenses/${extra}/cancel`, { reason: 'typed twice' }).expect(204);
    await boss.post(`/projects/${site}/expenses/${extra}/cancel`, { reason: 'again' }).expect(409);
    await boss.patch(`/projects/${site}/expenses/${extra}`, { date: today, amount: '9', category: 'OTHER' }).expect(409);
    await boss.patch(`/projects/${site}/expenses/${first}`, { ...cement, amount: '1000' }).expect(200);
    now = await money();
    expect(now.spent).toBe('1140.000');
    const list = (await boss.get(`/projects/${site}/expenses`).expect(200)).body;
    expect(list.total).toBe(2);
    expect(list.items.find((e: { id: string }) => e.id === extra)).toMatchObject({ voided: true, voidReason: 'typed twice' });

    const receipt = await h.http().post(`/api/v1/projects/${site}/expenses/${first}/attachments`)
      .auth(boss.token, { type: 'bearer' }).attach('file', Buffer.from('%PDF-1.4'), 'receipt.pdf').expect(201);
    await boss.get(`/projects/${site}/expenses/${first}/attachments/${receipt.body.id}`).expect(200);
    const card = (await boss.get('/dashboard')).body.money.find((m: { id: string }) => m.id === site);
    expect(card).toMatchObject({ spent: '1140.000', received: '2000.000', overBudget: true });
  });

  it('shows money to nobody without the right to see it', async () => {
    for (const person of [worker, supervisor]) {
      await person.get(`/projects/${site}/money`).expect(404);
      await person.get(`/projects/${site}/expenses`).expect(404);
    }
    await supervisor.get(`/projects/${project}/money`).expect(403);
    await worker.post(`/projects/${project}/expenses`, { date: today, amount: '1', category: 'OTHER' }).expect(403);
    expect((await worker.get('/dashboard')).body).not.toHaveProperty('money');
    const rival = await h.login('boss@rival-ops.test');
    await rival.get(`/projects/${site}/money`).expect(404);
  });
});

describe('payroll', () => {
  const day = (n: number) => addDays(today, n);
  let labourer: string;

  beforeAll(async () => {
    labourer = (await boss.post('/employees', { reference: 'PAY-1', firstName: 'Ali', lastName: 'Labourer' }).expect(201)).body.id;
    await boss.post(`/projects/${project}/employees`, { employeeId: labourer }).expect(204);
    for (const n of [-10, -9, -1]) {
      await boss.put(`/projects/${project}/attendance`, { date: day(n), entries: [{ employeeId: labourer, status: 'PRESENT', hours: 8, overtimeHours: 0 }] }).expect(204);
    }
    await boss.put(`/payroll/${labourer}/schedule`, { frequency: 'DAILY', payDay: 1 }).expect(204);
  });

  const account = async () => (await boss.get(`/payroll/${labourer}`).expect(200)).body;

  it('prices each day at the rate agreed for its date', async () => {
    expect((await account()).unpricedDays).toBe(3);
    await boss.post(`/payroll/${labourer}/rates`, { dailyRate: '50', effectiveFrom: day(-30) }).expect(204);
    expect((await account()).earned).toBe('150.000');
    await boss.post(`/payroll/${labourer}/rates`, { dailyRate: '60', effectiveFrom: day(-5) }).expect(204);
    const a = await account();
    expect(a.earned).toBe('160.000');
    expect(a.dailyRate).toBe('60.000');
    expect(a.byRate.map((r: { dailyRate: string; days: number }) => [r.dailyRate, r.days])).toEqual([['50.000', 2], ['60.000', 1]]);
  });

  it('keeps what is owed after payments and cancellations', async () => {
    const paid = (await boss.post(`/payroll/${labourer}/payments`, { date: today, amount: '100' }).expect(201)).body.id;
    expect(await account()).toMatchObject({ paid: '100.000', owed: '60.000', dueNow: '60.000', state: 'DUE' });
    await boss.post(`/payroll/${labourer}/payments/${paid}/cancel`, { reason: 'Typed twice' }).expect(204);
    expect(await account()).toMatchObject({ paid: '0.000', owed: '160.000' });
    await boss.post(`/payroll/${labourer}/payments/${paid}/cancel`, { reason: 'Again' }).expect(409);
    await boss.post(`/payroll/${labourer}/payments`, { date: today, amount: '200' }).expect(201);
    expect(await account()).toMatchObject({ owed: '-40.000', dueNow: '0.000', state: 'ADVANCE' });
  });

  it('pays a different day rate on each project, over time', async () => {
    const second = (await boss.post('/projects', { reference: 'PAY-P2', name: 'Second site' }).expect(201)).body.id;
    await boss.post(`/projects/${second}/employees`, { employeeId: labourer }).expect(204);
    await boss.put(`/projects/${second}/attendance`, { date: day(-2), entries: [{ employeeId: labourer, status: 'PRESENT', hours: 8, overtimeHours: 0 }] }).expect(204);
    // Usual rate (60 since five days ago) until the project gets its own.
    expect((await account()).earned).toBe('220.000');
    await boss.post(`/payroll/${labourer}/rates`, { dailyRate: '90', effectiveFrom: day(-3), projectId: second }).expect(204);
    let a = await account();
    expect(a).toMatchObject({ earned: '250.000', dailyRate: '60.000', projectRates: 1 });
    expect(a.projects.find((p: { id: string }) => p.id === second)).toMatchObject({ ownRate: true, dailyRate: '90.000', days: 1, earned: '90.000' });
    // A change of the usual rate leaves the project with its own rate alone.
    await boss.post(`/payroll/${labourer}/rates`, { dailyRate: '70', effectiveFrom: day(-5) }).expect(204);
    a = await account();
    expect(a.earned).toBe('260.000');
    await boss.delete(`/payroll/${labourer}/rates/${second}`).expect(204);
    expect((await account()).earned).toBe('240.000');
    await boss.post(`/payroll/${labourer}/rates`, { dailyRate: '90', effectiveFrom: today, projectId: labourer }).expect(400);
  });

  it('is closed to people who may not see salaries', async () => {
    for (const session of [pm, supervisor, worker]) {
      await session.get('/payroll').expect(403);
      await session.post(`/payroll/${labourer}/payments`, { date: today, amount: '1' }).expect(403);
    }
    await supervisor.get('/material-costs').expect(403);
    expect((await boss.get('/material-costs').expect(200)).body).toHaveProperty('total');
    await hr.get('/payroll').expect(200);
    await hr.put(`/payroll/${labourer}/schedule`, { frequency: 'WEEKLY', payDay: 20 }).expect(400);
  });
});

describe('traites and cash', () => {
  let chief: Session;
  const day = (n: number) => addDays(today, n);
  const view = async (days = 30) => (await chief.get(`/treasury?days=${days}`).expect(200)).body;

  beforeAll(async () => {
    const company = await h.company('cashco');
    await company.user('chief@cash.test', 'company_owner');
    chief = await h.login('chief@cash.test');
  });

  it('says when the money will not be enough, and by how much', async () => {
    await chief.put('/treasury/balance', { amount: '1000' }).expect(204);
    await chief.post('/treasury/dues', { direction: 'PAY', kind: 'TRAITE', party: 'Cement Co', amount: '800', dueDate: day(5), months: 2 }).expect(204);
    await chief.post('/treasury/dues', { direction: 'RECEIVE', kind: 'CHEQUE', party: 'Client', amount: '100', dueDate: day(20) }).expect(204);
    expect(await view()).toMatchObject({ available: '1000.000', toPay: '800.000', toReceive: '100.000', after: '300.000', shortfall: null });
    const wide = await view(60);
    expect(wide).toMatchObject({ toPay: '1600.000', after: '-500.000', shortfall: { amount: '500.000' } });
  });

  it('moves the money in hand when something is paid, and back when reopened', async () => {
    const first = (await view()).events.find((e: { due?: { party: string } }) => e.due?.party === 'Cement Co').due.id;
    await chief.post(`/treasury/dues/${first}/settle`, { date: today }).expect(204);
    expect(await view()).toMatchObject({ available: '200.000', toPay: '0.000', after: '300.000' });
    await chief.post(`/treasury/dues/${first}/settle`, { date: today }).expect(409);
    await chief.post(`/treasury/dues/${first}/reopen`, {}).expect(204);
    expect((await view()).available).toBe('1000.000');
    await chief.post(`/treasury/dues/${first}/cancel`, { reason: 'Entered twice' }).expect(204);
    expect((await view()).toPay).toBe('0.000');
  });

  it('is kept to those who handle payments, inside their own company', async () => {
    for (const session of [pm, supervisor, worker, hr]) await session.get('/treasury').expect(403);
    expect((await boss.get('/treasury').expect(200)).body.events.every((e: { type: string }) => e.type === 'WAGES')).toBe(true);
  });
});
