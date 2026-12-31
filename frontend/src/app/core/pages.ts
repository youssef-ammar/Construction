import { inject } from '@angular/core';
import { CanActivateChildFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

/** The pages an owner can give to a user, in the order a restricted user lands on them. */
export const PAGES = [
  'quick', 'pointage', 'projects', 'categories', 'dashboard', 'finance',
  'statistics', 'payroll', 'treasury', 'materials', 'clients', 'workforce', 'spending',
] as const;
export type Page = (typeof PAGES)[number];
/** Page -> whether amounts are shown there. */
export type Pages = Partial<Record<Page, boolean>>;

/** Which pages open an address; an address that is not listed is left to the permissions. */
export function pagesFor(url: string): readonly string[] | null {
  const first = url.split(/[/?#]/)[1] ?? '';
  if (first === 'suppliers') return ['categories'];
  if (first === 'ouvriers') return ['payroll', 'categories'];
  if (first === 'print') return ['projects'];
  return (PAGES as readonly string[]).includes(first) ? [first] : null;
}

export const firstPage = (pages: Pages): string => `/${PAGES.find((p) => p in pages) ?? 'profile'}`;

export const pageGuard: CanActivateChildFn = (_route, state) => {
  const pages = inject(AuthService).me()?.pages;
  const owners = pagesFor(state.url);
  return !pages || !owners || owners.some((p) => p in pages) || inject(Router).createUrlTree([firstPage(pages)]);
};
