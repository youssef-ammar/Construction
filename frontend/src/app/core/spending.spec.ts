import { SpendLine, bounds, group, total } from './spending';

const line = (amount: string, supplier: string | null, workId: string | null = null): SpendLine => ({
  date: '2026-12-01', amount, category: 'MATERIALS', categoryName: null, supplier, projectId: 'p', project: 'Villa', workId, work: workId, note: null,
});

describe('spending', () => {
  it('adds up by supplier, largest first, whatever the capitals', () => {
    const groups = group([line('0.100', 'Steel'), line('5.000', 'Sand'), line('0.200', 'steel'), line('1.000', null)], 'supplier');
    expect(groups.map((g) => [g.line.supplier, g.total])).toEqual([['Sand', 5], [null, 1], ['Steel', 0.3]]);
  });

  it('keeps what has no work together', () => {
    expect(group([line('1.000', 'a', 'w1'), line('2.000', 'b'), line('3.000', 'c')], 'work').map((g) => [g.key, g.total])).toEqual([['', 5], ['w1', 1]]);
  });

  it('has no total when amounts are hidden', () => {
    expect(total([line('•••', 'a')])).toBeNaN();
  });

  it('knows the days of a period', () => {
    expect(bounds('lastMonth', '2026-01-15')).toEqual(['2025-12-01', '2025-12-31']);
    expect(bounds('month', '2028-02-10')).toEqual(['2028-02-01', '2028-02-29']);
    expect(bounds('all', '2026-01-15')).toEqual(['', '']);
  });
});
