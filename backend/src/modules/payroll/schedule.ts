import { addDays, fromDay, toDay } from '../../common/dates';

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

/** Monday is 1, Sunday is 7. */
const weekday = (day: string) => ((fromDay(day).getUTCDay() + 6) % 7) + 1;

const monthDay = (day: string, payDay: number, monthsLater: number): string => {
  const d = fromDay(day);
  return toDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthsLater, payDay)))!;
};

/**
 * The most recent payday up to `today`, and the one that comes next (today itself, if today is payday).
 * Work done up to the last payday is due; work after it waits for the next one.
 */
export function paydays(frequency: Frequency, payDay: number, today: string): { last: string; next: string } {
  if (frequency === 'DAILY') return { last: today, next: today };
  if (frequency === 'WEEKLY') {
    const last = addDays(today, -((weekday(today) - payDay + 7) % 7));
    return { last, next: last === today ? today : addDays(last, 7) };
  }
  const last = monthDay(today, payDay, fromDay(today).getUTCDate() >= payDay ? 0 : -1);
  return { last, next: last === today ? today : monthDay(last, payDay, 1) };
}
