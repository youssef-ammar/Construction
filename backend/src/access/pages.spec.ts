import { hideAmounts, pagePermissions, readPages, showsAmounts } from './pages';

describe('pages', () => {
  it('grants nothing without a page, and never deleting or approving', () => {
    expect(pagePermissions({})).toEqual([]);
    const all = pagePermissions({ projects: true, categories: true, quick: true, pointage: true, dashboard: true, finance: true, statistics: true, payroll: true, treasury: true, materials: true, clients: true, workforce: true });
    expect(all.filter((p) => /\.(delete|approve|manage|reject)$/.test(p))).toEqual([]);
    expect(all.filter((p) => /^(users|roles|permissions|company|audit)\./.test(p))).toEqual([]);
  });

  it('ignores what is not a page', () => {
    expect(readPages({ quick: false, users: true, finance: 'yes' })).toEqual({ quick: false });
    expect(readPages(null)).toBeNull();
  });

  it('decides amounts page by page', () => {
    const pages = { quick: false, treasury: true };
    expect(showsAmounts(pages, '/treasury')).toBe(true);
    expect(showsAmounts(pages, '/finance/recent')).toBe(false);
    expect(showsAmounts(pages, '/something-new')).toBe(false);
  });

  it('hides money and leaves the rest', () => {
    expect(hideAmounts({ total: '1250.000', items: [{ name: 'A', quantity: '2', date: '2026-01-01', owed: '-3.500' }], n: 3, none: null }))
      .toEqual({ total: '•••', items: [{ name: 'A', quantity: '2', date: '2026-01-01', owed: '•••' }], n: 3, none: null });
  });
});
