import { Prisma } from '@prisma/client';
import { addDays, fromDay, toDay } from '../../common/dates';
import { Frequency, paydays } from '../payroll/schedule';

const zero = new Prisma.Decimal(0);

/** The same day `months` later; the 31st becomes the last day of a shorter month. */
export function addMonths(day: string, months: number): string {
  const d = fromDay(day);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0)).getUTCDate();
  return toDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, Math.min(d.getUTCDate(), last))))!;
}

export interface Wages {
  frequency: Frequency;
  payDay: number;
  owed: Prisma.Decimal;
  dueNow: Prisma.Decimal;
  /** What this worker has been earning per calendar day lately. */
  perDay: Prisma.Decimal;
}

/**
 * When wages will leave: what is due today, then on each payday what is already owed
 * plus, as an estimate, what the worker keeps earning at their recent pace.
 */
export function wagePayouts(worker: Wages, today: string, until: string): { date: string; amount: Prisma.Decimal; estimated: boolean }[] {
  const out: { date: string; amount: Prisma.Decimal; estimated: boolean }[] = [];
  if (worker.dueNow.gt(0)) out.push({ date: today, amount: worker.dueNow, estimated: false });
  // Negative when paid in advance: coming work uses that up first.
  let waiting = worker.owed.minus(worker.dueNow);
  let estimated = false;
  for (let day = today; day <= until; day = addDays(day, 1)) {
    if (day > today && worker.perDay.gt(0)) {
      waiting = waiting.plus(worker.perDay);
      estimated = true;
    }
    if (paydays(worker.frequency, worker.payDay, day).next === day && waiting.gt(0)) {
      out.push({ date: day, amount: waiting.toDecimalPlaces(3), estimated });
      waiting = zero;
      estimated = false;
    }
  }
  return out;
}
