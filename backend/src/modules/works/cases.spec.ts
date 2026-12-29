import { Prisma } from '@prisma/client';
import { addCases, casesOf } from './cases';

const d = (v: string | number) => new Prisma.Decimal(v);
const text = (c: ReturnType<typeof casesOf>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.toFixed(3)]));
const fixed = (amount: string, percent: number) => ({ amount: d(amount), quantity: null, executed: d(percent) });

describe('the three cases of a piece of work', () => {
  it('splits a price that is 60% done and partly paid', () => {
    expect(text(casesOf(fixed('20000', 60), d(5000)))).toEqual({
      total: '20000.000', executedPaid: '5000.000', executedUnpaid: '7000.000', notExecuted: '8000.000', advance: '0.000',
    });
  });

  it('measures by quantity when there is one', () => {
    const tiling = { amount: d(5250), quantity: d(150), executed: d(40) };
    expect(text(casesOf(tiling, d(0)))).toMatchObject({ executedUnpaid: '1400.000', notExecuted: '3850.000' });
  });

  it('keeps money paid ahead of the work apart', () => {
    expect(text(casesOf(fixed('1000', 10), d(400)))).toMatchObject({ executedPaid: '100.000', executedUnpaid: '0.000', notExecuted: '600.000', advance: '300.000' });
  });

  it('always adds up to the total, whatever the rounding', () => {
    for (const [amount, percent, paid] of [['1000', 33.333, '0.001'], ['0.001', 50, '0'], ['999.999', 66.667, '700']] as const) {
      const c = addCases([casesOf(fixed(amount, percent), d(paid)), casesOf(fixed('10', 100), d(10))]);
      expect(c.executedPaid.plus(c.executedUnpaid).plus(c.notExecuted).plus(c.advance).toFixed(3)).toBe(c.total.toFixed(3));
    }
  });
});
