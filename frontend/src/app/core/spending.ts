export interface SpendLine {
  date: string; amount: string; category: string; categoryName: string | null; supplier: string | null;
  projectId: string | null; project: string | null; workId: string | null; work: string | null; note: string | null;
}
export type Grouping = 'supplier' | 'project' | 'category' | 'work';
export type Period = 'all' | 'month' | 'lastMonth' | 'year' | 'custom';

export interface SpendGroup { key: string; line: SpendLine; total: number; lines: SpendLine[] }

/** First and last day of a period, as YYYY-MM-DD; an empty side is open. */
export function bounds(period: Period, today: string, from = '', to = ''): [string, string] {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const month = (year: number, index: number): [string, string] => {
    const first = new Date(Date.UTC(year, index, 1));
    return [first.toISOString().slice(0, 10), new Date(Date.UTC(year, index + 1, 0)).toISOString().slice(0, 10)];
  };
  if (period === 'month') return month(y, m - 1);
  if (period === 'lastMonth') return month(y, m - 2);
  if (period === 'year') return [`${y}-01-01`, `${y}-12-31`];
  return period === 'custom' ? [from, to] : ['', ''];
}

const KEYS: Record<Grouping, (l: SpendLine) => string> = {
  supplier: (l) => l.supplier?.trim().toLocaleLowerCase() ?? '',
  project: (l) => l.projectId ?? '',
  category: (l) => l.categoryName ?? l.category,
  work: (l) => l.workId ?? '',
};

/** Amounts are added in thousandths, the smallest unit of the currency. Hidden ones give NaN. */
const thousandths = (amount: string): number => Math.round(Number(amount) * 1000);
export const total = (lines: SpendLine[]): number => lines.reduce((sum, l) => sum + thousandths(l.amount), 0) / 1000;

/** The largest first. */
export function group(lines: SpendLine[], by: Grouping): SpendGroup[] {
  const groups = new Map<string, SpendLine[]>();
  for (const line of lines) {
    const key = KEYS[by](line);
    const list = groups.get(key);
    if (list) list.push(line);
    else groups.set(key, [line]);
  }
  return [...groups]
    .map(([key, list]) => ({ key, line: list[0]!, total: total(list), lines: list }))
    .sort((a, b) => b.total - a.total || 0);
}
