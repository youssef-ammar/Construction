import { HttpClient, HttpContext } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ANONYMOUS, AuthService } from '../core/auth.service';
import { LANGUAGES, LanguageService } from '../core/language.service';
import { NotifyService } from '../core/notify.service';
import { UI } from '../shared/material';

export const PASSWORD_RULES = [Validators.required, Validators.minLength(10), Validators.maxLength(128), Validators.pattern(/^(?=.*\p{L})(?=.*\d).*$/u)];
const anonymous = () => ({ context: new HttpContext().set(ANONYMOUS, true) });

@Component({
  imports: [...UI, RouterLink],
  template: `
    <main class="flex min-h-dvh items-center justify-center p-4">
      <mat-card appearance="outlined" class="w-full max-w-sm p-6">
        <h1 class="m-0 text-lg font-semibold">{{ 'app.name' | translate }}</h1>
        <p class="muted mt-1">{{ title() | translate }}</p>

        @if (done()) {
          <p role="status">{{ done()! | translate }}</p>
        } @else {
          <form [formGroup]="form" (ngSubmit)="submit()" class="flex flex-col gap-1">
            @if (mode !== 'reset') {
              <mat-form-field><mat-label>{{ 'auth.email' | translate }}</mat-label>
                <input matInput type="email" formControlName="email" autocomplete="username" /></mat-form-field>
            }
            @if (mode !== 'forgot') {
              <mat-form-field><mat-label>{{ (mode === 'reset' ? 'auth.newPassword' : 'auth.password') | translate }}</mat-label>
                <input matInput type="password" formControlName="password" [autocomplete]="mode === 'reset' ? 'new-password' : 'current-password'" />
                @if (mode === 'reset') { <mat-hint>{{ 'auth.rule' | translate }}</mat-hint> }
              </mat-form-field>
            }
            @if (error()) { <p class="error-text" role="alert">{{ error() }}</p> }
            <button mat-flat-button type="submit" class="mt-3" [disabled]="form.invalid || busy()">
              {{ (mode === 'login' ? 'auth.signIn' : mode === 'forgot' ? 'auth.sendLink' : 'common.save') | translate }}
            </button>
          </form>
        }

        <div class="mt-4 flex items-center justify-between text-sm">
          @if (mode === 'login') { <a routerLink="/forgot-password">{{ 'auth.forgot' | translate }}</a> }
          @else { <a routerLink="/login">{{ 'auth.back' | translate }}</a> }
          <button mat-button type="button" [matMenuTriggerFor]="languages" [attr.aria-label]="'nav.language' | translate"><mat-icon>language</mat-icon></button>
          <mat-menu #languages="matMenu">
            @for (l of langs; track l.code) { <button mat-menu-item type="button" (click)="language.use(l.code)">{{ l.label }}</button> }
          </mat-menu>
        </div>
      </mat-card>
    </main>`,
})
export class AuthPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);
  readonly language = inject(LanguageService);
  readonly langs = LANGUAGES;

  readonly mode = this.route.snapshot.data['mode'] as 'login' | 'forgot' | 'reset';
  private readonly token = new URLSearchParams(this.route.snapshot.fragment ?? '').get('token') ?? '';
  readonly title = signal(this.mode === 'login' ? 'auth.signIn' : this.mode === 'forgot' ? 'auth.forgotTitle' : 'auth.setTitle');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly done = signal<string | null>(null);

  private readonly fb = inject(NonNullableFormBuilder);
  readonly form = this.fb.group({
    email: this.fb.control({ value: '', disabled: this.mode === 'reset' }, [Validators.required, Validators.email]),
    password: this.fb.control({ value: '', disabled: this.mode === 'forgot' }, this.mode === 'reset' ? PASSWORD_RULES : [Validators.required]),
  });

  async submit(): Promise<void> {
    if (this.form.invalid) return;
    this.busy.set(true);
    this.error.set('');
    const { email, password } = this.form.getRawValue();
    try {
      if (this.mode === 'login') {
        await this.auth.login(email, password);
        const next = this.route.snapshot.queryParamMap.get('next');
        // Only same-app paths, so a crafted link cannot send the user elsewhere.
        await this.router.navigateByUrl(next?.startsWith('/') && !next.startsWith('//') ? next : '/dashboard');
      } else if (this.mode === 'forgot') {
        await firstValueFrom(this.http.post('/api/v1/auth/forgot-password', { email }, anonymous()));
        this.done.set('auth.linkSent');
      } else {
        await firstValueFrom(this.http.post('/api/v1/auth/reset-password', { token: this.token, password }, anonymous()));
        this.done.set('auth.passwordSet');
      }
    } catch (e) {
      this.error.set(this.notify.message(e));
    } finally {
      this.busy.set(false);
    }
  }
}
