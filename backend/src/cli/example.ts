import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { OWNER_ROLE } from '../access/role-templates';
import type { Tx } from '../common/database/database';
import { addDays, fromDay, toDay, todayIn } from '../common/dates';
import { STANDARD_DAY_HOURS, dayCost } from '../modules/hr/pay';
import { sum } from '../modules/money/totals';
import { paydays } from '../modules/payroll/schedule';
import { linkDefault } from '../modules/money/categories';

/**
 * Run by hand, once: empties one company and fills it with an invented project. It runs in the release
 * step only while EXAMPLE_COMPANY holds the exact name of the company, and never twice for the same one,
 * so a variable left behind cannot wipe real work entered later.
 */
const MARK = 'company.replaced_with_example';

/** Children before parents. Accounts, roles, sessions, departments and the audit trail stay. */
export const CLEARED = [
  'attachments', 'payments', 'employee_bonuses', 'money_dues', 'cash_balances', 'client_payments', 'wage_payments', 'expenses', 'client_invoices', 'work_items', 'category_suppliers', 'suppliers', 'recurring_expenses', 'expense_categories',
  'timesheet_entries', 'timesheets', 'leave_requests', 'attendances', 'report_lines', 'daily_reports', 'task_comments', 'task_dependencies', 'task_assignees',
  'tasks', 'milestones', 'phase_measurements', 'project_phases', 'team_members', 'teams', 'project_assignments', 'employee_rates', 'employee_compensations',
  'certifications', 'employees', 'project_members', 'sites', 'projects', 'clients',
] as const;

export async function replaceWithExample(db: PrismaClient, companyName: string): Promise<string> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.bypass', 'on', true)`;
    const wanted = companyName.trim().toLowerCase();
    const found = (await tx.company.findMany()).filter((c) => c.name.trim().toLowerCase() === wanted);
    if (found.length !== 1) return `Example data: ${found.length} companies are named "${companyName}". Nothing was changed.`;
    const company = found[0]!;
    if (await tx.auditLog.count({ where: { companyId: company.id, action: MARK } })) return `Example data: already done for "${company.name}". Nothing was changed.`;
    const owner = await tx.user.findFirst({ where: { companyId: company.id, status: 'ACTIVE', roles: { some: { role: { key: OWNER_ROLE } } } }, orderBy: { createdAt: 'asc' } });
    if (!owner) return `Example data: "${company.name}" has no active owner. Nothing was changed.`;

    await tx.permissionOverride.deleteMany({ where: { companyId: company.id, projectId: { not: null } } });
    for (const table of CLEARED) await tx.$executeRaw`DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE company_id = ${company.id}::uuid`;
    await fill(tx, company, owner.id);
    await tx.auditLog.create({ data: { companyId: company.id, actorId: owner.id, action: MARK, entityType: 'company', entityId: company.id } });
    return `Example data: "${company.name}" was emptied and now holds the example project.`;
  }, { timeout: 180_000, maxWait: 20_000 });
}

async function fill(tx: Tx, company: { id: string; currency: string; timezone: string }, ownerId: string): Promise<void> {
  const companyId = company.id;
  const { currency } = company;
  const today = todayIn(company.timezone);
  const on = (offset: number) => fromDay(addDays(today, offset));
  const by = { companyId, createdById: ownerId };
  const d = (v: number | string) => new Prisma.Decimal(v);

  const client = randomUUID();
  await tx.client.createMany({ data: [
    { id: client, companyId, name: 'Sami Gharbi', contactName: 'Sami Gharbi', phone: '+216 00 000 001', email: 'sami@example.com', address: 'Hammamet' },
    { companyId, name: 'Résidence Les Oliviers', contactName: 'Leïla Mansour', phone: '+216 00 000 002', email: 'contact@example.com', address: 'Nabeul' },
  ] });

  // The contract and its supplements: [name, unit price, quantity, unit, done, received, supplement, agreed on, status].
  const works = ([
    ['Terrassement et fondations', 28000, null, null, 100, 28000, false, -80, 'executedPaid'],
    ['Gros œuvre : dalles et poteaux', 145, 320, 'm²', 240, 25000, false, -80, 'executedUnpaid'],
    ['Maçonnerie', 32, 540, 'm²', 200, 0, false, -80, 'executedUnpaid'],
    ['Plomberie et sanitaires', 14500, null, null, 30, 0, false, -80, 'notExecuted'],
    ['Électricité', 12800, null, null, 0, 0, false, -80, 'notExecuted'],
    ['Carrelage', 42, 280, 'm²', 0, 0, false, -80, 'notExecuted'],
    ['Peinture', 9.5, 900, 'm²', 0, 0, false, -80, 'notExecuted'],
    ['Mur de clôture', 120, 45, 'ml', 45, 5400, true, -45, 'executedPaid'],
    ['Piscine 6 × 3 m', 22000, null, null, 20, 6000, true, -20, 'advance'],
    ['Pergola en bois', 4800, null, null, 0, 0, true, -6, 'notExecuted'],
  ] as const).map(([name, price, quantity, unit, executed, received, supplement, agreed, status]) => ({
    received, row: { ...by, id: randomUUID(), name, price: d(price), quantity: quantity && d(quantity), unit, executed: d(executed), status, supplement, date: on(agreed), amount: d(price).times(quantity ?? 1) },
  }));

  const projectId = randomUUID();
  await tx.project.create({ data: {
    id: projectId, companyId, reference: 'EX-001', name: 'Villa Hammamet', location: 'Hammamet', projectType: 'Villa individuelle', status: 'ACTIVE', currency,
    description: 'Projet exemple : toutes les personnes et tous les montants sont inventés.', clientId: client, managerId: ownerId, supervisorId: ownerId,
    startDate: on(-75), expectedEndDate: on(120), initialBudget: d(105000), contractValue: sum(works.filter((w) => !w.row.supplement).map((w) => w.row.amount)),
  } });
  const manager = await tx.role.findUniqueOrThrow({ where: { companyId_key: { companyId, key: 'project_manager' } } });
  await tx.projectMember.create({ data: { companyId, projectId, userId: ownerId, roleId: manager.id } });
  const siteId = randomUUID();
  await tx.site.create({ data: { id: siteId, companyId, projectId, name: 'Chantier principal', address: 'Hammamet' } });

  const phases = ([
    ['Fondations', 2, -75, -45, 28000, 100], ['Structure', 3, -44, 9, 35000, 75], ['Maçonnerie', 2, -15, 30, 14000, 35],
    ['Plomberie et électricité', 2, -5, 60, 16000, 15], ['Finitions', 1, 60, 120, 12000, 0],
  ] as const).map(([name, weight, start, end, budget, progress], sortOrder) => ({
    id: randomUUID(), companyId, projectId, name, sortOrder, weight: d(weight), startDate: on(start), endDate: on(end), budget: d(budget), progress,
  }));
  await tx.projectPhase.createMany({ data: phases });
  const [groundwork, structure, masonry, networks, finishing] = phases.map((p) => p.id) as [string, string, string, string, string];
  await tx.milestone.createMany({ data: [
    { companyId, projectId, phaseId: groundwork, name: 'Fondations terminées', dueDate: on(-45), completedAt: on(-46) },
    { companyId, projectId, phaseId: structure, name: 'Dalle du toit coulée', dueDate: on(9) },
    { companyId, projectId, phaseId: finishing, name: 'Remise des clés', dueDate: on(120) },
  ] });

  const tasks = ([
    ['Implantation et terrassement', groundwork, 'COMPLETED', 'HIGH', -75, -62, 100], ['Couler les fondations', groundwork, 'COMPLETED', 'HIGH', -61, -46, 100],
    ['Ferraillage des poteaux du 1er étage', structure, 'COMPLETED', 'MEDIUM', -40, -22, 100], ['Coffrage de la dalle du toit', structure, 'IN_PROGRESS', 'URGENT', -8, 3, 60],
    ['Couler la dalle du toit', structure, 'TODO', 'URGENT', 4, 9, 0], ['Murs extérieurs', masonry, 'IN_PROGRESS', 'HIGH', -15, 10, 40],
    ['Livraison des briques', masonry, 'BLOCKED', 'HIGH', -6, -2, 0], ['Passage des tuyaux', networks, 'IN_PROGRESS', 'MEDIUM', -5, 14, 30],
    ['Plan électrique à valider', networks, 'TODO', 'MEDIUM', 1, 6, 0], ['Choix du carrelage avec le client', finishing, 'TODO', 'LOW', 10, 25, 0],
  ] as const).map(([title, phaseId, status, priority, start, due, progress]) => ({
    ...by, id: randomUUID(), projectId, title, phaseId, status, priority, startDate: on(start), dueDate: on(due), progress, estimatedHours: d(24),
  }));
  await tx.task.createMany({ data: tasks });
  await tx.taskAssignee.createMany({ data: tasks.map((t) => ({ companyId, taskId: t.id, userId: ownerId })) });
  await tx.taskDependency.create({ data: { companyId, taskId: tasks[4]!.id, dependsOnId: tasks[3]!.id } });
  await tx.taskComment.create({ data: { companyId, taskId: tasks[6]!.id, authorId: ownerId, body: 'Le fournisseur a repoussé la livraison. À relancer.' } });

  await tx.workItem.createMany({ data: works.map((w) => ({ ...w.row, projectId })) });

  const suppliers = ([
    ['MATERIALS', 'Ciment El Binaa', null], ['MATERIALS', 'Acier Jasmin', null], ['MATERIALS', 'Sable et Gravier du Golfe', null],
    ['SUBCONTRACTOR', 'Terrassement Sahel', 'Terrassement'], ['SUBCONTRACTOR', 'Ali Ben Salah', 'Plomberie'], ['SUBCONTRACTOR', 'Karim Trabelsi', 'Électricité'],
  ] as const).map(([kind, name, service], i) => ({ id: randomUUID(), companyId, kind, name, service, phone: `+216 00 000 01${i}` }));
  await tx.supplier.createMany({ data: suppliers });
  for (const supplier of suppliers) await linkDefault(tx, companyId, supplier);
  const who = (name: string) => suppliers.find((s) => s.name === name)!;

  // [day, amount, paid, kind, supplier or payee, phase, due, note]. No phase: a general cost of the company.
  const expenses = ([
    [-72, 6500, 6500, 'SUBCONTRACTOR', 'Terrassement Sahel', groundwork, null, 'Fouilles et évacuation'],
    [-60, 9800, 9800, 'MATERIALS', 'Ciment El Binaa', groundwork, null, 'Ciment des fondations'],
    [-58, 3150, 3150, 'MATERIALS', 'Sable et Gravier du Golfe', groundwork, null, 'Sable et gravier'],
    [-38, 12600, 0, 'MATERIALS', 'Acier Jasmin', structure, null, 'Acier : payé par chèque et traites'],
    [-30, 2400, 2400, 'EQUIPMENT', 'Location de grue', structure, null, '2 semaines de grue'],
    [-18, 7450, 4000, 'MATERIALS', 'Ciment El Binaa', structure, -5, 'Béton de la dalle'],
    [-12, 680, 680, 'TRANSPORT', 'Transport de briques', masonry, null, null],
    [-7, 1800, 1800, 'SUBCONTRACTOR', 'Karim Trabelsi', networks, null, 'Gaines électriques'],
    [-4, 3200, 1500, 'SUBCONTRACTOR', 'Ali Ben Salah', networks, 4, 'Première tranche de plomberie'],
    [-35, 900, 900, 'OTHER', 'Loyer du bureau', null, null, null], [-5, 900, 900, 'OTHER', 'Loyer du bureau', null, null, null],
    [-10, 350, 350, 'OTHER', 'Comptable', null, null, null],
  ] as const).map(([day, amount, paid, category, payee, phaseId, due, note]) => {
    const supplier = category === 'MATERIALS' || category === 'SUBCONTRACTOR' ? who(payee) : null;
    return { paid, row: { ...by, id: randomUUID(), projectId: phaseId ? projectId : null, phaseId, date: on(day), amount: d(amount), category, payee, supplierId: supplier?.id ?? null, service: supplier?.service ?? null, dueDate: due === null ? null : on(due), note } };
  });
  await tx.expense.createMany({ data: expenses.map((e) => e.row) });
  const steel = expenses.find((e) => e.row.payee === 'Acier Jasmin')!.row;

  const cheque = randomUUID();
  const due = { ...by, direction: 'PAY' as const };
  await tx.moneyDue.createMany({ data: [
    { ...due, id: cheque, kind: 'CHEQUE', party: 'Acier Jasmin', number: 'CH-1001', amount: d(4200), dueDate: on(-20), settledOn: on(-20), settledAt: on(-20), expenseId: steel.id },
    { ...due, kind: 'TRAITE', party: 'Acier Jasmin', number: 'TR-2001', amount: d(4200), dueDate: on(6), expenseId: steel.id },
    { ...due, kind: 'TRAITE', party: 'Acier Jasmin', number: 'TR-2002', amount: d(4200), dueDate: on(36), expenseId: steel.id },
    { ...due, kind: 'CHEQUE', party: 'Location d’échafaudage', number: 'CH-1002', amount: d(1150), dueDate: on(-2) },
    { ...due, kind: 'OTHER', party: 'Loyer du bureau', amount: d(900), dueDate: on(25) },
    { ...by, direction: 'RECEIVE', kind: 'TRAITE', party: 'Sami Gharbi', number: 'TR-9001', amount: d(9800), dueDate: on(10) },
  ] });

  // Workers are paid on Saturdays, so the last week worked is what is owed today.
  const payday = paydays('WEEKLY', 6, today).last;
  const workers = ([
    ['Mohamed', 'Trabelsi', 'Chef de chantier', '12.5'], ['Hedi', 'Jaziri', 'Maçon', '9.5'], ['Walid', 'Khelifi', 'Ferrailleur', '8.75'],
    ['Anis', 'Bouazizi', 'Manœuvre', '6'], ['Nizar', 'Hamdi', 'Manœuvre', '6'],
  ] as const).map(([firstName, lastName, position, hourly], i) => ({ id: randomUUID(), reference: `EMP-00${i + 1}`, firstName, lastName, position, hourly: d(hourly) }));
  await tx.employee.createMany({ data: workers.map(({ hourly: _, ...w }, i) => ({ ...w, companyId, phone: `+216 00 000 02${i}`, employmentDate: on(-75), payFrequency: 'WEEKLY' as const, payDay: 6 })) });
  await tx.employeeCompensation.createMany({ data: workers.map((w) => ({ companyId, employeeId: w.id, currency, hourlyRate: w.hourly, dailyRate: w.hourly.times(STANDARD_DAY_HOURS), overtimeMultiplier: d('1.5') })) });
  await tx.employeeRate.createMany({ data: workers.map((w) => ({ companyId, employeeId: w.id, effectiveFrom: on(-75), dailyRate: w.hourly.times(STANDARD_DAY_HOURS) })) });
  await tx.projectAssignment.createMany({ data: workers.map((w) => ({ companyId, projectId, employeeId: w.id })) });
  const teamId = randomUUID();
  await tx.team.create({ data: { id: teamId, companyId, projectId, name: 'Équipe gros œuvre', supervisorId: workers[0]!.id } });
  await tx.teamMember.createMany({ data: workers.map((w) => ({ companyId, teamId, employeeId: w.id })) });
  await tx.certification.create({ data: { companyId, employeeId: workers[0]!.id, name: 'Sécurité sur chantier', issuer: 'Organisme exemple', expiresOn: on(200) } });

  const attendance = workers.flatMap((w, i) =>
    Array.from({ length: 27 }, (_, n) => n - 27).filter((n) => on(n).getUTCDay() !== 0).map((n) => {
      const absent = i === 3 && n === -9;
      const overtime = absent || n % 6 !== 0 ? 0 : 1;
      const hours = d(absent ? 0 : STANDARD_DAY_HOURS + overtime);
      const rate = { costRate: w.hourly, overtimeMultiplier: d('1.5'), cost: dayCost(hours, d(overtime), w.hourly, d('1.5')) };
      return {
        companyId, projectId, employeeId: w.id, recordedById: ownerId, phaseId: n < -15 ? structure : masonry, date: on(n),
        status: absent ? ('ABSENT' as const) : ('PRESENT' as const), hours, overtimeHours: d(overtime), ...(!absent && rate),
      };
    }),
  );
  await tx.attendance.createMany({ data: attendance });
  const paidUntil = addDays(payday, -7);
  const wages = workers.map((w) => ({ id: w.id, amount: sum(attendance.filter((a) => a.employeeId === w.id && toDay(a.date)! <= paidUntil).map((a) => a.cost ?? d(0))) })).filter((w) => w.amount.gt(0));

  const payments: Prisma.PaymentCreateManyInput[] = [
    ...works.filter((w) => w.received).map((w, i): Prisma.PaymentCreateManyInput => ({
      ...by, projectId, workItemId: w.row.id, direction: 'IN', category: 'CLIENT', method: i % 2 ? 'CHEQUE' : 'TRANSFER', date: on([-55, -25, -14, -3][i]!), amount: d(w.received), party: 'Sami Gharbi',
    })),
    ...expenses.filter((e) => e.paid).map((e): Prisma.PaymentCreateManyInput => ({
      ...by, projectId: e.row.projectId, expenseId: e.row.id, direction: 'OUT', method: 'TRANSFER', date: e.row.date, amount: d(e.paid), initial: true,
    })),
    { ...by, projectId, expenseId: steel.id, dueId: cheque, direction: 'OUT', method: 'CHEQUE', date: on(-20), amount: d(4200), party: 'Acier Jasmin', reference: 'CH-1001' },
    ...wages.map((w): Prisma.PaymentCreateManyInput => ({ ...by, employeeId: w.id, direction: 'OUT', method: 'CASH', date: fromDay(paidUntil), amount: w.amount, note: 'Paie de la semaine' })),
  ];
  await tx.payment.createMany({ data: payments });
  const moved = (direction: 'IN' | 'OUT') => sum(payments.filter((p) => p.direction === direction).map((p) => p.amount as Prisma.Decimal));
  await tx.cashBalance.create({ data: { ...by, date: on(0), amount: moved('IN').minus(moved('OUT')) } });

  const reports = ([
    [-2, 'Ensoleillé', 'Coffrage de la dalle du toit, côté est.', null], [-1, 'Nuageux', 'Coffrage côté ouest et murs extérieurs.', 'Briques non livrées : une équipe ralentie.'],
  ] as const).map(([n, weather, workPerformed, problems]) => ({
    id: randomUUID(), companyId, projectId, siteId, authorId: ownerId, clientKey: randomUUID(), reportDate: on(n), status: 'SUBMITTED' as const, submittedAt: on(n),
    weather, workPerformed, problems, workersPresent: workers.length, workingHours: d(STANDARD_DAY_HOURS),
  }));
  await tx.dailyReport.createMany({ data: reports });
  await tx.reportLine.createMany({ data: reports.flatMap((r) => [
    { companyId, reportId: r.id, kind: 'WORK' as const, description: 'Coffrage posé', quantity: d(35), unit: 'm²' },
    { companyId, reportId: r.id, kind: 'MATERIAL' as const, description: 'Bois de coffrage', quantity: d(20), unit: 'planches' },
  ]) });
}

async function main(): Promise<void> {
  const name = process.env.EXAMPLE_COMPANY;
  if (!name?.trim()) return;
  const db = new PrismaClient({ datasourceUrl: process.env.MIGRATION_DATABASE_URL });
  try {
    console.log(await replaceWithExample(db, name));
  } finally {
    await db.$disconnect();
  }
}
if (require.main === module) void main();
