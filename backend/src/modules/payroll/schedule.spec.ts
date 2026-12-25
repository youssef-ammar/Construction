import { paydays } from './schedule';

describe('paydays', () => {
  it('pays daily workers today', () => {
    expect(paydays('DAILY', 6, '2026-12-23')).toEqual({ last: '2026-12-23', next: '2026-12-23' });
  });

  it('finds the weekly payday before and after', () => {
    // 2026-12-23 is a Wednesday; day 6 is Saturday.
    expect(paydays('WEEKLY', 6, '2026-12-23')).toEqual({ last: '2026-12-19', next: '2026-12-26' });
    expect(paydays('WEEKLY', 6, '2026-12-26')).toEqual({ last: '2026-12-26', next: '2026-12-26' });
  });

  it('finds the monthly payday across a year end', () => {
    expect(paydays('MONTHLY', 28, '2027-01-05')).toEqual({ last: '2026-12-28', next: '2027-01-28' });
    expect(paydays('MONTHLY', 1, '2026-12-25')).toEqual({ last: '2026-12-01', next: '2027-01-01' });
  });
});
