import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';
import { firstPage } from './pages';

export const signedIn: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.restore();
  return auth.signedIn() || router.createUrlTree(['/login'], { queryParams: { next: state.url } });
};

export const permission = (code: string): CanActivateFn => () =>
  inject(AuthService).can(code) || inject(Router).createUrlTree(['/projects']);

/** The app opens where the day's entries are made: money for who records it, attendance for the others. */
export const start: CanActivateFn = () => {
  const auth = inject(AuthService);
  const pages = auth.me()?.pages;
  if (pages) return inject(Router).createUrlTree([firstPage(pages)]);
  const first = auth.can('expenses.create') ? '/quick' : auth.me()?.permissions.any.includes('attendance.create') ? '/pointage' : '/dashboard';
  return inject(Router).createUrlTree([first]);
};

export const platformAdmin: CanActivateFn = () =>
  inject(AuthService).me()?.isPlatformAdmin || inject(Router).createUrlTree(['/projects']);
