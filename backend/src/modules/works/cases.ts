import { Prisma } from '@prisma/client';
import { sum } from '../money/totals';

const zero = new Prisma.Decimal(0);

export interface Priced {
  amount: Prisma.Decimal;
  quantity: Prisma.Decimal | null;
  executed: Prisma.Decimal;
}

export interface Cases {
  total: Prisma.Decimal;
  executedPaid: Prisma.Decimal;
  executedUnpaid: Prisma.Decimal;
  notExecuted: Prisma.Decimal;
  /** Paid before the work was done. Kept apart, so the four parts always add up to the total. */
  advance: Prisma.Decimal;
}

/** Splits the price of one piece of work by what is done and what is paid. */
export function casesOf(work: Priced, paid: Prisma.Decimal): Cases {
  const done = work.amount.times(work.executed).dividedBy(work.quantity ?? 100).toDecimalPlaces(3);
  return {
    total: work.amount,
    executedPaid: Prisma.Decimal.min(done, paid),
    executedUnpaid: Prisma.Decimal.max(zero, done.minus(paid)),
    notExecuted: work.amount.minus(Prisma.Decimal.max(done, paid)),
    advance: Prisma.Decimal.max(zero, paid.minus(done)),
  };
}

export function addCases(list: Cases[]): Cases {
  const total = (key: keyof Cases) => sum(list.map((c) => c[key]));
  return { total: total('total'), executedPaid: total('executedPaid'), executedUnpaid: total('executedUnpaid'), notExecuted: total('notExecuted'), advance: total('advance') };
}
