import { firstPage, pagesFor } from './pages';

describe('pages', () => {
  it('knows which page opens an address', () => {
    expect(pagesFor('/projects/1/works')).toEqual(['projects']);
    expect(pagesFor('/ouvriers/e1')).toEqual(['payroll', 'categories']);
    expect(pagesFor('/profile')).toBeNull();
  });

  it('lands a restricted user on the first page they have', () => {
    expect(firstPage({ treasury: false, pointage: true })).toBe('/pointage');
    expect(firstPage({})).toBe('/profile');
  });
});
