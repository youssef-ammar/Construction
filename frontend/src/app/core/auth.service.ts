import { PushService } from './push.service';
import type { Page } from './pages';
import { HttpClient, HttpContext, HttpContextToken } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, firstValueFrom, from, tap } from 'rxjs';
import { Me } from './models';
import { LanguageService } from './language.service';

/** Marks requests that must not get a bearer token or trigger a refresh. */
export const ANONYMOUS = new HttpContextToken<boolean>(() => false);
const anonymous = () => ({ context: new HttpContext().set(ANONYMOUS, true), headers: { 'X-Requested-With': 'erp' } });

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly push = inject(PushService);
  private readonly router = inject(Router);
  private readonly language = inject(LanguageService);

  /** Kept in memory only; the refresh token lives in an HttpOnly cookie. */
  private accessToken: string | null = null;
  private refreshing: Promise<string> | null = null;
  private ready: Promise<void> | null = null;

  readonly me = signal<Me | null>(null);
  readonly signedIn = computed(() => this.me() !== null);

  get token(): string | null {
    return this.accessToken;
  }

  /** UI hint only. The API enforces every permission itself. */
  /** Whether the owner's choice of pages lets this one be opened. */
  opens(page: Page): boolean {
    const pages = this.me()?.pages;
    return !pages || page in pages;
  }

  /** Deleting and cancelling are not part of what pages give. */
  mayUndo(): boolean {
    return !this.me()?.pages;
  }

  can(permission: string, projectId?: string): boolean {
    const p = this.me()?.permissions;
    if (!p) return false;
    const scoped = projectId ? p.projects[projectId] : undefined;
    return (scoped ?? p.company).includes(permission);
  }

  /** Restores the session from the cookie once, on first navigation. */
  restore(): Promise<void> {
    return (this.ready ??= this.refresh().then(() => this.loadMe()).catch(() => this.clear()));
  }

  async login(email: string, password: string): Promise<void> {
    const res = await firstValueFrom(this.http.post<{ accessToken: string }>('/api/v1/auth/login', { email, password }, anonymous()));
    this.accessToken = res.accessToken;
    await this.loadMe();
    this.ready = Promise.resolve();
  }

  /** One refresh at a time, across tabs too: a token spent twice would end the session. */
  refresh(): Promise<string> {
    return (this.refreshing ??= this.locked(async () => {
      const res = await firstValueFrom(this.http.post<{ accessToken: string }>('/api/v1/auth/refresh', {}, anonymous()));
      return (this.accessToken = res.accessToken);
    }).finally(() => (this.refreshing = null)));
  }

  refresh$(): Observable<string> {
    return from(this.refresh()).pipe(tap({ error: () => this.expire() }));
  }

  /** Everything on screen belongs to one company, so the app starts again in the other. */
  async switchCompany(companyId: string): Promise<void> {
    await this.locked(() => firstValueFrom(this.http.post('/api/v1/auth/switch-company', { companyId })));
    location.assign('/');
  }

  async loadMe(): Promise<void> {
    const me = await firstValueFrom(this.http.get<Me>('/api/v1/auth/me'));
    this.me.set(me);
    this.language.use(me.language);
    void this.push.refresh().catch(() => undefined);
  }

  /** Saved to the profile first: the profile's language is applied on every load. */
  async setLanguage(language: string): Promise<void> {
    await firstValueFrom(this.http.patch('/api/v1/auth/me', { language }));
    await this.loadMe();
  }

  async logout(): Promise<void> {
    // The next person to hold this phone must not receive this user's notifications.
    await this.push.disable().catch(() => undefined);
    await firstValueFrom(this.http.post('/api/v1/auth/logout', {}, anonymous())).catch(() => undefined);
    this.expire();
  }

  expire(): void {
    this.clear();
    void this.router.navigateByUrl('/login');
  }

  private clear(): void {
    this.accessToken = null;
    this.me.set(null);
  }

  private locked<T>(work: () => Promise<T>): Promise<T> {
    return 'locks' in navigator ? (navigator.locks.request('erp-refresh', work) as Promise<T>) : work();
  }
}
