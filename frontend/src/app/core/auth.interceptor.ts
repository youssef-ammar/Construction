import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, switchMap, throwError } from 'rxjs';
import { ANONYMOUS, AuthService } from './auth.service';

const withToken = (req: HttpRequest<unknown>, token: string | null) =>
  token ? req.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : req;

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  // Check the request first: translation files load while TranslateService is being built, and
  // AuthService depends on it, so injecting AuthService here unconditionally is a DI cycle.
  if (req.context.get(ANONYMOUS) || !req.url.startsWith('/api/')) return next(req);
  const auth = inject(AuthService);
  return next(withToken(req, auth.token)).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401) return throwError(() => error);
      const code = (error.error as { code?: string } | null)?.code;
      if (code !== 'TOKEN_EXPIRED') {
        auth.expire();
        return throwError(() => error);
      }
      return auth.refresh$().pipe(switchMap((token) => next(withToken(req, token))));
    }),
  );
};
