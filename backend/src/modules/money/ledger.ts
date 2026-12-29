import { Prisma } from '@prisma/client';
import type { Tx } from '../../common/database/database';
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
  const [days, payments] = await Promise.all([
    tx.attendance.findMany({ where: { cost: { gt: 0 } }, select: { employeeId: true, projectId: true, date: true, cost: true } }),
    tx.payment.findMany({ where: { employeeId: { not: null }, voidedAt: null }, select: { employeeId: true, amount: true } }),
  ]);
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

export async function projectCash(tx: Tx, projectId: string) {
  const [moved, open, labour] = await Promise.all([
    tx.payment.findMany({ where: { projectId, voidedAt: null } }),
    outstanding(tx, { projectId }, { projectId }),
    wages(tx),
  ]);
  const total = (direction: 'IN' | 'OUT') => sum(moved.filter((p) => p.direction === direction).map((p) => p.amount));
  return {
    received: total('IN'),
    paidOut: total('OUT').plus(labour.paid.get(projectId) ?? zero),
    toPay: open.toPay.plus(labour.owed.get(projectId) ?? zero),
    toReceive: open.toReceive,
    invoiced: open.invoiced,
  };
}

/** The whole company in its own currency, projects and general costs together. */
export async function companyCash(tx: Tx, currency: string) {
  const foreign = (await tx.project.findMany({ where: { currency: { not: currency } }, select: { id: true } })).map((p) => p.id);
  const ours = { OR: [{ projectId: null }, { projectId: { notIn: foreign } }] };
  const [moved, open, labour, general] = await Promise.all([
    tx.payment.findMany({ where: { ...ours, voidedAt: null } }),
    outstanding(tx, ours, ours),
    wages(tx),
    tx.expense.findMany({ where: { projectId: null, voidedAt: null } }),
  ]);
  const total = (direction: 'IN' | 'OUT') => sum(moved.filter((p) => p.direction === direction).map((p) => p.amount));
  const received = total('IN');
  const paidOut = total('OUT');
  return {
    received,
    paidOut,
    balance: received.minus(paidOut),
    toPay: open.toPay.plus(labour.owedTotal),
    toReceive: open.toReceive,
    general: sum(general.map((e) => e.amount)),
  };
}
