import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';
import { Me } from './models';

const tick = () => new Promise((resolve) => setTimeout(resolve));

describe('authentication', () => {
  let auth: AuthService;
  let http: HttpClient;
  let server: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideTranslateService(), provideHttpClient(withInterceptors([authInterceptor])), provideHttpClientTesting()],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpClient);
    server = TestBed.inject(HttpTestingController);
  });

  it('evaluates permissions per project', () => {
    auth.me.set({ permissions: { company: ['users.view'], projects: { a: ['tasks.view'] }, any: [] } } as unknown as Me);
    expect(auth.can('users.view')).toBe(true);
    expect(auth.can('tasks.view', 'a')).toBe(true);
    expect(auth.can('tasks.view')).toBe(false);
    expect(auth.can('tasks.view', 'b')).toBe(false);
  });

  it('refreshes once for several expired requests and retries them', async () => {
    const results: unknown[] = [];
    http.get('/api/v1/a').subscribe((r) => results.push(r));
    http.get('/api/v1/b').subscribe((r) => results.push(r));
    for (const url of ['/api/v1/a', '/api/v1/b']) {
      server.expectOne(url).flush({ code: 'TOKEN_EXPIRED' }, { status: 401, statusText: 'Unauthorized' });
    }
    await tick();
    const refresh = server.expectOne('/api/v1/auth/refresh');
    expect(refresh.request.headers.get('X-Requested-With')).toBe('erp');
    refresh.flush({ accessToken: 'new' });
    await tick();
    for (const url of ['/api/v1/a', '/api/v1/b']) {
      const retry = server.expectOne(url);
      expect(retry.request.headers.get('Authorization')).toBe('Bearer new');
      retry.flush(url);
    }
    expect(results).toEqual(['/api/v1/a', '/api/v1/b']);
    server.verify();
  });

  it('never attaches the token to non-API requests', () => {
    http.get('/i18n/en.json').subscribe();
    expect(server.expectOne('/i18n/en.json').request.headers.has('Authorization')).toBe(false);
  });
});
