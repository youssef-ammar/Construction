import { Prisma } from '@prisma/client';
import { allocateWages, statusOf } from './ledger';

const d = (n: number) => new Prisma.Decimal(n);
const day = (employeeId: string, projectId: string, date: string, cost: number) => ({ employeeId, projectId, date: new Date(date), cost: d(cost) });
const plain = (map: Map<string, Prisma.Decimal>) => Object.fromEntries([...map].map(([k, v]) => [k, v.toNumber()]));

describe('allocateWages', () => {
  const days = [day('ali', 'bridge', '2026-01-02', 60), day('ali', 'tunnel', '2026-01-03', 60), day('ali', 'bridge', '2026-01-01', 60), day('sami', 'tunnel', '2026-01-01', 40)];

  it('pays each worker’s oldest days first and shares the money by project', () => {
    const { paid, owed } = allocateWages(days, new Map([['ali', d(150)]]));
    expect(plain(paid)).toEqual({ bridge: 120, tunnel: 30 });
    expect(plain(owed)).toEqual({ bridge: 0, tunnel: 70 });
  });

  it('leaves an advance unassigned and does not lend it to another worker', () => {
    const { paid, owed } = allocateWages(days, new Map([['ali', d(500)]]));
    expect(plain(paid)).toEqual({ bridge: 120, tunnel: 60 });
    expect(plain(owed)).toEqual({ bridge: 0, tunnel: 40 });
  });
});

describe('statusOf', () => {
  it('follows what has been paid', () => {
    expect([statusOf(d(10), d(0)), statusOf(d(10), d(4)), statusOf(d(10), d(10))]).toEqual(['UNPAID', 'PARTIAL', 'PAID']);
  });
});
