import { DatePipe, JsonPipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { AuditEntry, Company, Department, PlatformCompany, SecurityEvent } from '../core/models';
import { NotifyService } from '../core/notify.service';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { PagedList } from '../shared/paged-list';
import { confirmer } from '../shared/ui';

@Component({
  imports: [...UI],
  template: `
    <app-page-header [heading]="'company.details' | translate" />
    <app-state [loading]="loading()" [error]="error()" (retry)="load()" />
    <div class="grid gap-4 lg:grid-cols-3" [hidden]="loading() || error()">
      <mat-card appearance="outlined" class="p-5 lg:col-span-2">
        <div class="mb-5 flex items-center gap-4">
          @if (logo()) { <img [src]="logo()" alt="" class="h-14 max-w-40 object-contain" /> }
          @else { <span class="icon-tile"><mat-icon aria-hidden="true">image</mat-icon></span> }
          @if (auth.can('company.update')) {
            <button mat-stroked-button type="button" (click)="file.click()">{{ 'company.logo' | translate }}</button>
            <input #file type="file" accept="image/png,image/jpeg,image/webp" hidden (change)="upload(file)" />
          }
        </div>
        <form [formGroup]="form" (ngSubmit)="save()" class="form-grid">
          <mat-form-field><mat-label>{{ 'common.name' | translate }}</mat-label><input matInput formControlName="name" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'company.taxId' | translate }}</mat-label><input matInput formControlName="taxId" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'auth.email' | translate }}</mat-label><input matInput type="email" formControlName="email" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'profile.phone' | translate }}</mat-label><input matInput formControlName="phone" dir="ltr" /></mat-form-field>
          <mat-form-field class="col-span-full"><mat-label>{{ 'company.address' | translate }}</mat-label><input matInput formControlName="address" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'company.currency' | translate }}</mat-label><input matInput formControlName="currency" maxlength="3" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'company.timezone' | translate }}</mat-label>
            <mat-select formControlName="timezone">@for (z of zones; track z) { <mat-option [value]="z">{{ z }}</mat-option> }</mat-select></mat-form-field>
          <mat-form-field><mat-label>{{ 'nav.language' | translate }}</mat-label>
            <mat-select formControlName="language">
              <mat-option value="en">English</mat-option><mat-option value="fr">Français</mat-option><mat-option value="ar">العربية</mat-option>
            </mat-select></mat-form-field>
          <mat-form-field><mat-label>{{ 'company.fiscalMonth' | translate }}</mat-label><input matInput type="number" min="1" max="12" formControlName="fiscalYearStartMonth" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'company.taxRate' | translate }}</mat-label><input matInput type="number" min="0" max="100" step="0.01" formControlName="defaultTaxRate" /></mat-form-field>
          @if (auth.can('company.update')) { <div class="col-span-full"><button mat-flat-button [disabled]="form.invalid">{{ 'common.save' | translate }}</button></div> }
        </form>
      </mat-card>

      @if (auth.can('departments.view')) {
        <mat-card appearance="outlined" class="self-start p-5">
          <h2 class="section">{{ 'company.departments' | translate }}</h2>
          @for (d of departments(); track d.id) {
            <div class="row">
              <span class="flex-1">{{ d.name }}</span><span class="muted text-sm" [matTooltip]="'company.members' | translate">{{ d.users }}</span>
              @if (auth.can('departments.manage')) {
                <button mat-icon-button type="button" (click)="editDepartment(d)" [attr.aria-label]="'common.edit' | translate"><mat-icon>edit</mat-icon></button>
                <button mat-icon-button type="button" (click)="removeDepartment(d)" [attr.aria-label]="'common.delete' | translate"><mat-icon>delete</mat-icon></button>
              }
            </div>
          } @empty { <app-empty icon="account_tree" /> }
          @if (auth.can('departments.manage')) { <button mat-stroked-button type="button" (click)="editDepartment(null)">{{ 'common.add' | translate }}</button> }
        </mat-card>
      }
    </div>`,
})
export class CompanyPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly dialogForm = formOpener();
  private readonly confirm = confirmer();
  private readonly fb = inject(NonNullableFormBuilder);
  readonly zones = ['UTC', ...Intl.supportedValuesOf('timeZone')];
  readonly loading = signal(true);
  readonly error = signal<unknown>(null);
  readonly departments = signal<Department[]>([]);
  readonly logo = signal<string | null>(null);
  readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(2)]], taxId: [''], email: ['', Validators.email], phone: [''], address: [''],
    currency: ['', [Validators.required, Validators.pattern(/^[A-Z]{3}$/)]], timezone: ['UTC'], language: ['en'],
    fiscalYearStartMonth: [1, [Validators.required, Validators.min(1), Validators.max(12)]],
    defaultTaxRate: [0, [Validators.required, Validators.min(0), Validators.max(100)]],
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.release());
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const company = await firstValueFrom(this.http.get<Company>('/api/v1/company'));
      const { id: _id, hasLogo, ...values } = company;
      this.form.patchValue(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v ?? ''])));
      if (!this.auth.can('company.update')) this.form.disable();
      if (hasLogo) await this.loadLogo();
      await this.loadDepartments();
    } catch (e) {
      this.error.set(e);
    }
    this.loading.set(false);
  }

  async save(): Promise<void> {
    await this.run(async () => {
      await firstValueFrom(this.http.patch('/api/v1/company', this.form.getRawValue()));
      await this.auth.loadMe();
    });
  }

  async upload(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    input.value = '';
    await this.run(async () => {
      await firstValueFrom(this.http.put('/api/v1/company/logo', body));
      await this.loadLogo();
    });
  }

  async editDepartment(d: Department | null): Promise<void> {
    const saved = await this.dialogForm({
      title: 'company.departments',
      fields: [{ name: 'name', label: 'company.departmentName', value: d?.name, validators: [Validators.required, Validators.minLength(2)], wide: true }],
      save: (v) => firstValueFrom(d ? this.http.patch(`/api/v1/departments/${d.id}`, v) : this.http.post('/api/v1/departments', v)),
    });
    if (saved) await this.loadDepartments();
  }

  async removeDepartment(d: Department): Promise<void> {
    if (!(await this.confirm('common.delete'))) return;
    await this.run(async () => {
      await firstValueFrom(this.http.delete(`/api/v1/departments/${d.id}`));
      await this.loadDepartments();
    });
  }

  private async loadDepartments(): Promise<void> {
    if (this.auth.can('departments.view')) this.departments.set(await firstValueFrom(this.http.get<Department[]>('/api/v1/departments')));
  }

  private async loadLogo(): Promise<void> {
    const blob = await firstValueFrom(this.http.get('/api/v1/company/logo', { responseType: 'blob' })).catch(() => null);
    this.release();
    this.logo.set(blob ? URL.createObjectURL(blob) : null);
  }

  private release(): void {
    const url = this.logo();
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

@Component({
  imports: [...UI, DatePipe, JsonPipe],
  template: `
    <app-page-header [heading]="'nav.audit' | translate" />
    <mat-tab-group>
      <mat-tab [label]="'audit.activity' | translate">
        <mat-card appearance="outlined" class="mt-4">
          <div class="filters px-4 pt-4">
            <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'audit.action' | translate }}</mat-label>
              <input matInput #q (input)="logs.filter('search', q.value)" /></mat-form-field>
          </div>
          @for (e of logs.items(); track e.id) {
            <details class="entry border-b border-(--ui-border) px-4 py-3">
              <summary class="flex flex-wrap items-center gap-3">
                <span class="muted text-sm">{{ e.createdAt | date: 'medium' }}</span><span class="font-semibold">{{ e.actorName ?? '—' }}</span>
                <span class="badge mono" dir="ltr">{{ e.action }}</span>
              </summary>
              <pre class="overflow-auto text-xs" dir="ltr">{{ { entity: e.entityType, id: e.entityId, before: e.before, after: e.after, ip: e.ip } | json }}</pre>
            </details>
          }
          <app-state [loading]="logs.loading()" [error]="logs.failed()" [empty]="!logs.total()" (retry)="logs.reload()" />
          <mat-paginator [length]="logs.total()" [pageIndex]="logs.page" [pageSize]="logs.pageSize" (page)="logs.paginate($event)" />
        </mat-card>
      </mat-tab>
      <mat-tab [label]="'audit.security' | translate">
        <mat-card appearance="outlined" class="mt-4">
          <div class="filters px-4 pt-4">
            <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'auth.email' | translate }}</mat-label>
              <input matInput #s (input)="security.filter('search', s.value)" /></mat-form-field>
          </div>
          @for (e of security.items(); track e.id) {
            <div class="row px-4">
              <span class="muted text-sm">{{ e.createdAt | date: 'medium' }}</span><span class="flex-1">{{ e.userName ?? e.email ?? '—' }}</span>
              <span class="badge mono" dir="ltr">{{ e.type }}</span><span class="muted text-sm">{{ e.ip }}</span>
            </div>
          }
          <app-state [loading]="security.loading()" [error]="security.failed()" [empty]="!security.total()" (retry)="security.reload()" />
          <mat-paginator [length]="security.total()" [pageIndex]="security.page" [pageSize]="security.pageSize" (page)="security.paginate($event)" />
        </mat-card>
      </mat-tab>
    </mat-tab-group>`,
})
export class AuditPage {
  readonly logs = new PagedList<AuditEntry>('/api/v1/audit-logs');
  readonly security = new PagedList<SecurityEvent>('/api/v1/security-events');
}

@Component({
  imports: [...UI],
  template: `
    <app-page-header [heading]="'nav.platform' | translate">
      <button mat-flat-button type="button" (click)="create()"><mat-icon>add</mat-icon>{{ 'platform.new' | translate }}</button>
    </app-page-header>
    <mat-card appearance="outlined">
      @for (c of companies(); track c.id) {
        <div class="row px-4">
          <span class="person flex-1"><app-avatar [name]="c.name" /><span class="row-title truncate">{{ c.name }}</span></span><span class="muted">{{ c.currency }}</span>
          <span class="muted text-sm">{{ 'platform.users' | translate }}: {{ c.users }}</span>
          <span class="badge" [attr.data-status]="c.status">{{ 'platform.status_' + c.status | translate }}</span>
          @if (c.id !== auth.me()?.company?.id) {
            <button mat-button type="button" (click)="toggle(c)">{{ (c.status === 'ACTIVE' ? 'platform.suspend' : 'platform.activate') | translate }}</button>
          }
        </div>
      }
      <app-state [loading]="loading()" [error]="error()" [empty]="!companies().length" (retry)="load()" />
    </mat-card>`,
})
export class PlatformPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly form = formOpener();
  private readonly confirm = confirmer();
  readonly companies = signal<PlatformCompany[]>([]);
  readonly loading = signal(true);
  readonly error = signal<unknown>(null);

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.companies.set(await firstValueFrom(this.http.get<PlatformCompany[]>('/api/v1/platform/companies')));
    } catch (e) {
      this.error.set(e);
    }
    this.loading.set(false);
  }

  async create(): Promise<void> {
    const required = [Validators.required];
    let sent = true;
    const saved = await this.form({
      title: 'platform.new',
      fields: [
        { name: 'name', label: 'common.name', validators: required },
        { name: 'currency', label: 'company.currency', value: 'TND', validators: [...required, Validators.pattern(/^[A-Z]{3}$/)] },
        { name: 'ownerFirstName', label: 'profile.firstName', validators: required },
        { name: 'ownerLastName', label: 'profile.lastName', validators: required },
        { name: 'ownerEmail', label: 'platform.ownerEmail', type: 'email', validators: [...required, Validators.email], wide: true },
      ],
      save: async (v) => {
        sent = (await firstValueFrom(this.http.post<{ invitationSent: boolean }>('/api/v1/platform/companies', v))).invitationSent;
      },
    });
    if (!saved) return;
    this.notify.success(sent ? 'users.invited' : 'users.inviteFailed');
    await this.load();
  }

  async toggle(c: PlatformCompany): Promise<void> {
    const action = c.status === 'ACTIVE' ? 'suspend' : 'activate';
    if (action === 'suspend' && !(await this.confirm('platform.suspend'))) return;
    try {
      await firstValueFrom(this.http.post(`/api/v1/platform/companies/${c.id}/${action}`, {}));
      await this.load();
    } catch (e) {
      this.notify.error(e);
    }
  }
}
