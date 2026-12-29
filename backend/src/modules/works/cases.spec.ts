import { Prisma, WorkStatus } from '@prisma/client';
import { addCases, casesOf } from './cases';

const work = (amount: string, status: WorkStatus) => ({ amount: new Prisma.Decimal(amount), status });
const text = (c: ReturnType<typeof casesOf>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.toFixed(3)]));

describe('the status of a piece of work', () => {
  it('counts the whole price under its status', () => {
    expect(text(casesOf(work('20000', 'executedUnpaid')))).toEqual({
      total: '20000.000', executedPaid: '0.000', executedUnpaid: '20000.000', notExecuted: '0.000', advance: '0.000',
    });
  });

  it('adds works up by status', () => {
    const all = addCases([work('1000', 'notExecuted'), work('400.500', 'advance'), work('10', 'notExecuted')].map(casesOf));
    expect(text(all)).toEqual({ total: '1410.500', executedPaid: '0.000', executedUnpaid: '0.000', notExecuted: '1010.000', advance: '400.500' });
  });
});
