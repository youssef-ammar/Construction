import { Prisma } from '@prisma/client';
import type { Tx } from '../../common/database/database';
import { addCases, casesOf } from '../works/cases';
import { sum } from './totals';

/**
 * What is owed (expenses, client invoices, wages) is kept apart from money that moved (payments).
 * Nothing here is stored: every status and balance is worked out from the records.
 */
const zero = new Prisma.Decimal(0);
type Amount = { amount: Prisma.Decimal; voidedAt: Date | null };

export const paidOf = (payments: Amount[]): Prisma.Decimal => sum(payments.filter((p) => !p.voidedAt).map((p) => p.amount));

export const statusOf = (amount: Prisma.Decimal, paid: Prisma.Decimal): 'UNPAID' | 'PARTIAL' | 'PAID' =>
  paid.gte(amount) ? 'PAID' : paid.gt(0) ? 'PARTIAL' : 'UNPAID';

export interface WorkedDay {
  employeeId: string;
  projectId: string;
  date: Date;
  cost: Prisma.Decimal;
}

/**
 * A wage payment is not tied to a project, so it settles each worker's oldest days first, and every
 * project gets the share for the days worked on it. Money beyond what was earned is an advance.
 */
export function allocateWages(days: WorkedDay[], paidByWorker: Map<string, Prisma.Decimal>) {
  const paid = new Map<string, Prisma.Decimal>();
  const owed = new Map<string, Prisma.Decimal>();
  const left = new Map(paidByWorker);
  const add = (map: Map<string, Prisma.Decimal>, key: string, value: Prisma.Decimal) => map.set(key, (map.get(key) ?? zero).plus(value));
  const ordered = [...days].sort((a, b) => a.date.getTime() - b.date.getTime() || a.projectId.localeCompare(b.projectId));
  for (const day of ordered) {
    const available = left.get(day.employeeId) ?? zero;
    const settled = Prisma.Decimal.min(available, day.cost);
    left.set(day.employeeId, available.minus(settled));
    add(paid, day.projectId, settled);
    add(owed, day.projectId, day.cost.minus(settled));
  }
  return { paid, owed };
}

export async function wages(tx: Tx) {
  const [attended, payments, bonuses] = await Promise.all([
    tx.attendance.findMany({ where: { cost: { gt: 0 } }, select: { employeeId: true, projectId: true, date: true, cost: true } }),
    tx.payment.findMany({ where: { employeeId: { not: null }, voidedAt: null }, select: { employeeId: true, amount: true } }),
    tx.employeeBonus.findMany({ where: { voidedAt: null } }),
  ]);
  // A prime is earned like a day of work, on no project.
  const days = [...attended, ...bonuses.map((b) => ({ employeeId: b.employeeId, projectId: '', date: b.date, cost: b.amount }))];
  const paidByWorker = new Map<string, Prisma.Decimal>();
  for (const p of payments) paidByWorker.set(p.employeeId!, (paidByWorker.get(p.employeeId!) ?? zero).plus(p.amount));
  const earnedByWorker = new Map<string, Prisma.Decimal>();
  for (const d of days) earnedByWorker.set(d.employeeId, (earnedByWorker.get(d.employeeId) ?? zero).plus(d.cost!));
  // One worker's advance does not reduce what another is owed.
  const owedTotal = sum([...earnedByWorker].map(([id, earned]) => Prisma.Decimal.max(zero, earned.minus(paidByWorker.get(id) ?? zero))));
  return { ...allocateWages(days.map((d) => ({ ...d, cost: d.cost! })), paidByWorker), owedTotal };
}

/** Unpaid part of the live expenses and invoices matching the filters. */
export async function outstanding(tx: Tx, expenses: Prisma.ExpenseWhereInput, invoices: Prisma.ClientInvoiceWhereInput) {
  const [bills, asked] = await Promise.all([
    tx.expense.findMany({ where: { ...expenses, voidedAt: null }, include: { payments: true } }),
    tx.clientInvoice.findMany({ where: { ...invoices, voidedAt: null }, include: { payments: true } }),
  ]);
  const open = (rows: { amount: Prisma.Decimal; payments: Amount[] }[]) => sum(rows.map((r) => Prisma.Decimal.max(zero, r.amount.minus(paidOf(r.payments)))));
  return { toPay: open(bills), toReceive: open(asked), invoiced: sum(asked.map((i) => i.amount)) };
}

/** What each project's contract work brings in. Projects without any are left out. */
export async function worksByProject(tx: Tx) {
  const [works, loose] = await Promise.all([
    tx.workItem.findMany({ where: { voidedAt: null }, include: { payments: true } }),
    tx.payment.findMany({ where: { projectId: { not: null }, direction: 'IN', workItemId: null, voidedAt: null } }),
  ]);
  const projects = new Map<string, typeof works>();
  for (const w of works) projects.set(w.projectId, [...(projects.get(w.projectId) ?? []), w]);
  return new Map([...projects].map(([id, list]) => {
    // Still to receive: what was not yet paid of the works marked as done and unpaid.
    const owed = sum(list.filter((w) => w.status === 'executedUnpaid').map((w) => Prisma.Decimal.max(zero, w.amount.minus(paidOf(w.payments)))));
    // Money received without naming a work still pays for work that is done.
    const unassigned = sum(loose.filter((p) => p.projectId === id).map((p) => p.amount));
    return [id, { notExecuted: addCases(list.map(casesOf)).notExecuted, toReceive: Prisma.Decimal.max(zero, owed.minus(unassigned)) }] as const;
  }));
}

export async function projectCash(tx: Tx, projectId: string) {
  const [moved, open, labour, works] = await Promise.all([
    tx.payment.findMany({ where: { projectId, voidedAt: null } }),
    outstanding(tx, { projectId }, { projectId }),
    wages(tx),
    worksByProject(tx),
  ]);
  const total = (direction: 'IN' | 'OUT') => sum(moved.filter((p) => p.direction === direction).map((p) => p.amount));
  return {
    received: total('IN'),
    paidOut: total('OUT').plus(labour.paid.get(projectId) ?? zero),
    toPay: open.toPay.plus(labour.owed.get(projectId) ?? zero),
    // Once the contract work is listed it says what is due; invoices only ask for the same money.
    toReceive: works.get(projectId)?.toReceive ?? open.toReceive,
    invoiced: open.invoiced,
  };
}

/** The whole company in its own currency: where money comes from, where it goes, and the totals. */
export async function companyCash(tx: Tx, currency: string) {
  const projects = await tx.project.findMany({ where: { currency }, orderBy: { name: 'asc' }, select: { id: true, name: true, archivedAt: true } });
  const ids = projects.map((p) => p.id);
  const ours = { OR: [{ projectId: null }, { projectId: { in: ids } }] };
  const [moved, bills, invoices, labour, works] = await Promise.all([
    tx.payment.findMany({ where: { ...ours, voidedAt: null } }),
    tx.expense.findMany({ where: { ...ours, voidedAt: null }, include: { payments: true } }),
    tx.clientInvoice.findMany({ where: { ...ours, voidedAt: null }, include: { payments: true } }),
    wages(tx),
    worksByProject(tx),
  ]);
  const total = (direction: 'IN' | 'OUT', id?: string | null) =>
    sum(moved.filter((p) => p.direction === direction && (id === undefined || (p.projectId === id && !p.employeeId))).map((p) => p.amount));
  const open = (rows: { projectId: string | null; amount: Prisma.Decimal; payments: Amount[] }[], id: string | null) =>
    sum(rows.filter((r) => r.projectId === id).map((r) => Prisma.Decimal.max(zero, r.amount.minus(paidOf(r.payments)))));

  const sources = projects.map((p) => ({
    id: p.id, name: p.name, archived: !!p.archivedAt,
    received: total('IN', p.id), toReceive: works.get(p.id)?.toReceive ?? open(invoices, p.id), notExecuted: works.get(p.id)?.notExecuted ?? zero,
    paidOut: total('OUT', p.id).plus(labour.paid.get(p.id) ?? zero), toPay: open(bills, p.id).plus(labour.owed.get(p.id) ?? zero),
  }));
  const general = { received: total('IN', null), toReceive: open(invoices, null), paidOut: total('OUT', null), toPay: open(bills, null) };
  const received = total('IN');
  const paidOut = total('OUT');
  return {
    received, paidOut, balance: received.minus(paidOut),
    toPay: sum(bills.map((b) => Prisma.Decimal.max(zero, b.amount.minus(paidOf(b.payments))))).plus(labour.owedTotal),
    toReceive: sum(sources.map((s) => s.toReceive)).plus(general.toReceive),
    general: sum(bills.filter((b) => !b.projectId).map((b) => b.amount)),
    sources, other: general,
    /** Paid to workers beyond the days they have worked: it belongs to no project yet. */
    wageAdvances: paidOut.minus(general.paidOut).minus(sum(sources.map((s) => s.paidOut))),
  };
}
