import { fromDay, toDay } from '../../common/dates';
import { companyToday } from '../../common/lookups';
import { Tx } from '../../common/database/database';

/** Every date a monthly charge falls due, from its first one up to `today`. */
export function monthlyDates(first: string, today: string): string[] {
  const [year, month, day] = first.split('-').map(Number) as [number, number, number];
  const dates: string[] = [];
  for (let i = 0; ; i++) {
    const last = new Date(Date.UTC(year, month + i, 0)).getUTCDate();
    const date = new Date(Date.UTC(year, month - 1 + i, Math.min(day, last))).toISOString().slice(0, 10);
    if (date > today) return dates;
    dates.push(date);
  }
}

/**
 * Creates the expenses that fixed charges owe by today. Called before company money is read,
 * so nothing has to run at night, and months missed while nobody looked are caught up.
 */
export async function postCharges(tx: Tx, companyId: string): Promise<void> {
  const charges = await tx.recurringExpense.findMany({ where: { stoppedAt: null } });
  if (!charges.length) return;
  const today = await companyToday(tx, companyId);
  const data = charges.flatMap((c) =>
    monthlyDates(toDay(c.firstDate)!, today).map((date) => ({
      companyId, createdById: c.createdById, payee: c.name, amount: c.amount, category: c.category, note: c.note,
      date: fromDay(date), dueDate: fromDay(date), recurringId: c.id, recurringMonth: fromDay(`${date.slice(0, 7)}-01`),
    })));
  // The unique index leaves out the months already there.
  if (data.length) await tx.expense.createMany({ data, skipDuplicates: true });
}
