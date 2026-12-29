import { Prisma } from '@prisma/client';
import type { Tx } from '../../common/database/database';

export interface SpendLine {
  projectId: string;
  category: string;
  phaseId: string | null;
  month: string;
  amount: Prisma.Decimal;
}

/**
 * Everything that left the contractor's pocket: recorded expenses plus the cost of attendance.
 * Cancelled entries and days without a pay rate are not money yet.
 */
export async function spending(tx: Tx, projectIds: string[]): Promise<SpendLine[]> {
  const [expenses, days] = await Promise.all([
    tx.expense.findMany({ where: { projectId: { in: projectIds }, voidedAt: null } }),
    tx.attendance.findMany({ where: { projectId: { in: projectIds }, cost: { gt: 0 } } }),
  ]);
  return [
    ...expenses.map((e) => ({ projectId: e.projectId!, category: e.category as string, phaseId: e.phaseId, month: e.date.toISOString().slice(0, 7), amount: e.amount })),
    ...days.map((d) => ({ projectId: d.projectId, category: 'LABOUR', phaseId: d.phaseId, month: d.date.toISOString().slice(0, 7), amount: d.cost! })),
  ];
}

export const sum = (values: Prisma.Decimal[]): Prisma.Decimal => values.reduce((total, v) => total.plus(v), new Prisma.Decimal(0));

export function totalsBy<T extends { amount: Prisma.Decimal }>(rows: T[], key: (row: T) => string): [string, Prisma.Decimal][] {
  const totals = new Map<string, Prisma.Decimal>();
  for (const row of rows) totals.set(key(row), (totals.get(key(row)) ?? new Prisma.Decimal(0)).plus(row.amount));
  return [...totals];
}
