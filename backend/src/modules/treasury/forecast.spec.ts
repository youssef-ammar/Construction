import { Prisma } from '@prisma/client';
import { addMonths, wagePayouts } from './forecast';

const d = (n: number) => new Prisma.Decimal(n);

describe('forecast', () => {
  it('keeps the end of the month when repeating', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2026-12-15', 2)).toBe('2027-02-15');
  });

  it('pays what is due today, then each payday', () => {
    // Friday 2026-12-25; pay day 6 is Saturday.
    const list = wagePayouts({ frequency: 'WEEKLY', payDay: 6, owed: d(300), dueNow: d(100), perDay: d(10) }, '2026-12-25', '2027-01-02');
    expect(list.map((p) => [p.date, p.amount.toNumber(), p.estimated])).toEqual([
      ['2026-12-25', 100, false], ['2026-12-26', 210, true], ['2027-01-02', 70, true],
    ]);
  });

  it('lets work use up an advance before paying again', () => {
    const list = wagePayouts({ frequency: 'DAILY', payDay: 1, owed: d(-25), dueNow: d(0), perDay: d(10) }, '2026-12-25', '2026-12-29');
    expect(list.map((p) => [p.date, p.amount.toNumber()])).toEqual([['2026-12-28', 5], ['2026-12-29', 10]]);
  });
});
