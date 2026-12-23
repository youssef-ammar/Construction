import { Prisma } from '@prisma/client';
import { isMonday, todayIn } from '../common/dates';
import { labourCost, worked } from './hr/pay';
import { weightedProgress } from './planning/progress';
import { createsCycle } from './tasks/rules';

const d = (v: string | number) => new Prisma.Decimal(v);

describe('operational rules', () => {
  it('weights phase progress', () => {
    expect(weightedProgress([{ weight: d(1), progress: 100 }, { weight: d(3), progress: 20 }])).toBe(40);
    expect(weightedProgress([])).toBeNull();
  });

  it('finds dependency loops, including indirect ones', () => {
    const edges = new Map([['b', ['a']], ['c', ['b']]]);
    expect(createsCycle('a', ['c'], edges)).toBe(true);
    expect(createsCycle('a', ['a'], edges)).toBe(true);
    expect(createsCycle('d', ['c'], edges)).toBe(false);
  });

  it('costs labour exactly, with the overtime multiplier', () => {
    expect(labourCost(d('8'), d('2'), d('10.10'), d('1.5')).toFixed(2)).toBe('111.10');
    expect(labourCost(d('0.1'), d('0'), d('0.25'), d('1.5')).toFixed(2)).toBe('0.03');
  });

  it('splits overtime after a standard day', () => {
    expect(worked(new Date('2026-01-01T07:00:00Z'), new Date('2026-01-01T17:30:00Z'))).toEqual({ hours: 10.5, overtimeHours: 2.5 });
  });

  it('works with calendar dates', () => {
    expect(isMonday('2026-12-21')).toBe(true);
    expect(isMonday('2026-12-23')).toBe(false);
    expect(todayIn('UTC')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
