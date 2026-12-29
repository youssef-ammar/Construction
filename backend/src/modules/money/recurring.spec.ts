import { monthlyDates } from './recurring';

describe('the dates of a monthly charge', () => {
  it('falls on the same day every month up to today', () => {
    expect(monthlyDates('2026-11-05', '2027-01-04')).toEqual(['2026-11-05', '2026-12-05']);
    expect(monthlyDates('2026-11-05', '2027-01-05')).toEqual(['2026-11-05', '2026-12-05', '2027-01-05']);
  });

  it('takes the last day of a shorter month without drifting', () => {
    expect(monthlyDates('2027-01-31', '2027-03-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
  });

  it('waits for the first date', () => {
    expect(monthlyDates('2027-02-01', '2027-01-31')).toEqual([]);
  });
});
