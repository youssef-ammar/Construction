import { Prisma } from '@prisma/client';
import type { Tx } from '../../common/database/database';
import { dayCost, hourlyCostRate } from './pay';

/**
 * Prices attendance rows. A row keeps the rate it was first priced at, so correcting hours or raising
 * someone's pay later does not rewrite what earlier days cost. Rows without a rate stay unpriced.
 */
export async function priceAttendance(tx: Tx, where: Prisma.AttendanceWhereInput): Promise<void> {
  const rows = await tx.attendance.findMany({ where });
  const pay = new Map(
    (await tx.employeeCompensation.findMany({ where: { employeeId: { in: rows.map((r) => r.employeeId) } } })).map((p) => [p.employeeId, p]),
  );
  const history = await tx.employeeRate.findMany({ where: { employeeId: { in: rows.map((r) => r.employeeId) } }, orderBy: { effectiveFrom: 'desc' } });
  for (const row of rows) {
    const current = pay.get(row.employeeId) ?? null;
    // The rate agreed for that project on that date comes first, then the usual rate, then the current pay record.
    const dated = history.filter((h) => h.employeeId === row.employeeId && h.effectiveFrom <= row.date);
    const agreed = dated.find((h) => h.projectId === row.projectId) ?? dated.find((h) => h.projectId === null);
    const rate = row.costRate ?? (agreed ? hourlyCostRate({ dailyRate: agreed.dailyRate, hourlyRate: agreed.dailyRate }) : hourlyCostRate(current));
    const multiplier = row.overtimeMultiplier ?? current?.overtimeMultiplier ?? new Prisma.Decimal(1);
    await tx.attendance.update({
      where: { id: row.id },
      data: rate ? { costRate: rate, overtimeMultiplier: multiplier, cost: dayCost(row.hours, row.overtimeHours, rate, multiplier).plus(row.overtimeAmount) } : { cost: null },
    });
  }
}
