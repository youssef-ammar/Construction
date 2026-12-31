import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { SecurityEvent, Session } from '../core/models';
import { NotifyService } from '../core/notify.service';
import { UI } from '../shared/material';
import { PASSWORD_RULES } from './auth';
import { Notifications } from './notifications';

@Component({
  imports: [...UI, DatePipe, Notifications],
  template: `
    <app-page-header [heading]="'nav.profile' | translate" />
    <div class="grid gap-4 lg:grid-cols-2">
      <mat-card appearance="outlined" class="p-5">
        <h2 class="section">{{ 'profile.details' | translate }}</h2>
        <div class="mb-5 flex items-center gap-4">
          @if (avatar()) { <img [src]="avatar()" alt="" class="avatar lg" /> }
          @else { <app-avatar size="lg" [name]="profile.controls.firstName.value + ' ' + profile.controls.lastName.value" /> }
          <button mat-stroked-button type="button" (click)="file.click()">{{ 'profile.photo' | translate }}</button>
          <input #file type="file" accept="image/png,image/jpeg,image/webp" hidden (change)="upload(file)" />
        </div>
        <form [formGroup]="profile" (ngSubmit)="saveProfile()" class="form-grid">
          <mat-form-field><mat-label>{{ 'profile.firstName' | translate }}</mat-label><input matInput formControlName="firstName" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'profile.lastName' | translate }}</mat-label><input matInput formControlName="lastName" /></mat-form-field>
          <mat-form-field class="col-span-full"><mat-label>{{ 'profile.phone' | translate }}</mat-label><input matInput formControlName="phone" dir="ltr" /></mat-form-field>
          <div class="col-span-full"><button mat-flat-button [disabled]="profile.invalid">{{ 'common.save' | translate }}</button></div>
        </form>
      </mat-card>

      <app-notifications />

      <mat-card appearance="outlined" class="p-5">
        <h2 class="section">{{ 'profile.security' | translate }}</h2>
        <form [formGroup]="password" (ngSubmit)="changePassword()" class="flex flex-col gap-1">
          <mat-form-field><mat-label>{{ 'auth.currentPassword' | translate }}</mat-label>
            <input matInput type="password" formControlName="currentPassword" autocomplete="current-password" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'auth.newPassword' | translate }}</mat-label>
            <input matInput type="password" formControlName="newPassword" autocomplete="new-password" />
            <mat-hint>{{ 'auth.rule' | translate }}</mat-hint></mat-form-field>
          <div class="mt-3"><button mat-flat-button [disabled]="password.invalid">{{ 'profile.changePassword' | translate }}</button></div>
        </form>
      </mat-card>

      <mat-card appearance="outlined" class="p-5">
        <h2 class="section">{{ 'profile.sessions' | translate }}</h2>
        @for (s of sessions(); track s.id) {
          <div class="row">
            <div class="min-w-0">
              <div class="truncate" dir="ltr">{{ s.userAgent || '—' }}</div>
              <div class="muted text-sm">{{ s.ip }} · {{ s.lastUsedAt | date: 'short' }}</div>
            </div>
            @if (s.current) { <span class="badge">{{ 'profile.current' | translate }}</span> }
            @else { <button mat-icon-button type="button" (click)="revoke(s.id)" [attr.aria-label]="'profile.revoke' | translate"><mat-icon>logout</mat-icon></button> }
          </div>
        }
      </mat-card>

      <mat-card appearance="outlined" class="p-5">
        <h2 class="section">{{ 'profile.history' | translate }}</h2>
        <div class="max-h-80 overflow-auto">
          @for (e of history(); track e.id) {
            <div class="row"><span class="mono" dir="ltr">{{ e.type }}</span><span class="muted text-sm">{{ e.ip }} · {{ e.createdAt | date: 'short' }}</span></div>
          }
        </div>
      </mat-card>
    </div>`,
})
export class ProfilePage {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly sessions = signal<Session[]>([]);
  readonly history = signal<SecurityEvent[]>([]);
  readonly avatar = signal<string | null>(null);

  private readonly me = this.auth.me()!;
  readonly profile = this.fb.group({
    firstName: [this.me.firstName, Validators.required],
    lastName: [this.me.lastName, Validators.required],
    phone: [this.me.phone ?? ''],
  });
  readonly password = this.fb.group({ currentPassword: ['', Validators.required], newPassword: ['', PASSWORD_RULES] });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.release());
    void this.load();
    if (this.me.hasAvatar) void this.loadAvatar();
  }

  async saveProfile(): Promise<void> {
    await this.run(async () => {
      await firstValueFrom(this.http.patch('/api/v1/auth/me', this.profile.getRawValue()));
      await this.auth.loadMe();
    });
  }

  async changePassword(): Promise<void> {
    await this.run(async () => {
      await firstValueFrom(this.http.post('/api/v1/auth/change-password', this.password.getRawValue()));
      this.password.reset();
      await this.load();
    });
  }

  async upload(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    input.value = '';
    await this.run(async () => {
      await firstValueFrom(this.http.put('/api/v1/auth/me/avatar', body));
      await this.loadAvatar();
    });
  }

  async revoke(id: string): Promise<void> {
    await this.run(async () => {
      await firstValueFrom(this.http.delete(`/api/v1/auth/sessions/${id}`));
      await this.load();
    });
  }

  private async load(): Promise<void> {
    try {
      this.sessions.set(await firstValueFrom(this.http.get<Session[]>('/api/v1/auth/sessions')));
      this.history.set(await firstValueFrom(this.http.get<SecurityEvent[]>('/api/v1/auth/login-history')));
    } catch (e) {
      this.notify.error(e);
    }
  }

  private async loadAvatar(): Promise<void> {
    const blob = await firstValueFrom(this.http.get('/api/v1/auth/me/avatar', { responseType: 'blob' })).catch(() => null);
    this.release();
    this.avatar.set(blob ? URL.createObjectURL(blob) : null);
  }

  private release(): void {
    const url = this.avatar();
    if (url) URL.revokeObjectURL(url);
  }

  private async run(work: () => Promise<void>): Promise<void> {
    try {
      await work();
      this.notify.success();
    } catch (e) {
      this.notify.error(e);
    }
  }
}
