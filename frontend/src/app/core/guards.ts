import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

export const signedIn: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.restore();
  return auth.signedIn() || router.createUrlTree(['/login'], { queryParams: { next: state.url } });
};

export const permission = (code: string): CanActivateFn => () =>
  inject(AuthService).can(code) || inject(Router).createUrlTree(['/projects']);

export const platformAdmin: CanActivateFn = () =>
  inject(AuthService).me()?.isPlatformAdmin || inject(Router).createUrlTree(['/projects']);
