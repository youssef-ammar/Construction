import { Prisma } from '@prisma/client';

export const STANDARD_DAY_HOURS = 8;

/** Cost of one timesheet line, computed in decimal arithmetic and rounded half-up to millimes. */
export function labourCost(
  hours: Prisma.Decimal, overtime: Prisma.Decimal, rate: Prisma.Decimal, multiplier: Prisma.Decimal,
): Prisma.Decimal {
  return hours.times(rate).plus(overtime.times(rate).times(multiplier)).toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP);
}

/** Splits time worked in a day into total and overtime hours. */
export function worked(checkIn: Date, checkOut: Date): { hours: number; overtimeHours: number } {
  const hours = Math.min(24, Math.round(((checkOut.getTime() - checkIn.getTime()) / 3_600_000) * 100) / 100);
  return { hours, overtimeHours: Math.round(Math.max(0, hours - STANDARD_DAY_HOURS) * 100) / 100 };
}

/** The hourly rate behind a day's cost. A daily rate, when set, covers a standard day. */
export function hourlyCostRate(pay: { dailyRate: Prisma.Decimal; hourlyRate: Prisma.Decimal } | null): Prisma.Decimal | null {
  if (!pay) return null;
  const rate = pay.dailyRate.gt(0) ? pay.dailyRate.dividedBy(STANDARD_DAY_HOURS).toDecimalPlaces(6) : pay.hourlyRate;
  return rate.gt(0) ? rate : null;
}

/** Attendance hours include overtime, unlike timesheet lines where the two are separate. */
export function dayCost(hours: Prisma.Decimal, overtime: Prisma.Decimal, rate: Prisma.Decimal, multiplier: Prisma.Decimal): Prisma.Decimal {
  return labourCost(hours.minus(overtime), overtime, rate, multiplier);
}
