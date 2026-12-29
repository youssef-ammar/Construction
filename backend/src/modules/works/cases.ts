import { Prisma, WorkStatus } from '@prisma/client';
import { sum } from '../money/totals';

const zero = new Prisma.Decimal(0);

export interface Priced {
  amount: Prisma.Decimal;
  status: WorkStatus;
}

/** The total and how much of it has each status, so the four parts always add up to the total. */
export type Cases = Record<'total' | WorkStatus, Prisma.Decimal>;

/** The whole price of a work counts under the status chosen for it. */
export function casesOf({ amount, status }: Priced): Cases {
  return { total: amount, executedPaid: zero, executedUnpaid: zero, notExecuted: zero, advance: zero, [status]: amount };
}

export function addCases(list: Cases[]): Cases {
  const total = (key: keyof Cases) => sum(list.map((c) => c[key]));
  return { total: total('total'), executedPaid: total('executedPaid'), executedUnpaid: total('executedUnpaid'), notExecuted: total('notExecuted'), advance: total('advance') };
}
