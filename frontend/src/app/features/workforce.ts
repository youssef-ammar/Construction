import { PagedList } from '../shared/paged-list';
import { HttpClient } from '@angular/common/http';
import { Component, OnInit, inject, input } from '@angular/core';
import { Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Department } from '../core/models';
import { ClientRecord, Compensation, Employee, EmployeeDetail, Team } from '../core/operations';
import { Column, DataTable, Fetched, Paged, RowAction, actor, downloader } from '../shared/data';
import { Field, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';

const req = [Validators.required];
const EMPLOYMENT = ['ACTIVE', 'ON_LEAVE', 'TERMINATED'] as const;

function employeeForm() {
  const http = inject(HttpClient);
  const form = formOpener();
  const auth = inject(AuthService);
  return async (e: EmployeeDetail | null): Promise<boolean> => {
    const users = auth.can('employees.update') ? await firstValueFrom(http.get<{ id: string; name: string }[]>('/api/v1/employee-user-options')) : [];
    const departments = auth.can('departments.view') ? await firstValueFrom(http.get<Department[]>('/api/v1/departments')) : [];
    const select = (name: string, label: string, value: string, list: { id: string; name: string }[]): Field => ({
      name, label, type: 'select', value, options: [{ value: '', labelKey: 'common.none' }, ...list.map((x) => ({ value: x.id, label: x.name }))],
    });
    return form({
      title: e ? 'common.edit' : 'employees.new',
      fields: [
        { name: 'reference', label: 'employees.reference', value: e?.reference, validators: req },
        { name: 'status', label: 'common.status', type: 'select', value: e?.status ?? 'ACTIVE', options: EMPLOYMENT.map((s) => ({ value: s, labelKey: `employmentStatus.${s}` })) },
        { name: 'firstName', label: 'profile.firstName', value: e?.firstName, validators: req },
        { name: 'lastName', label: 'profile.lastName', value: e?.lastName, validators: req },
        { name: 'position', label: 'employees.position', value: e?.position },
        { name: 'employmentDate', label: 'employees.employed', type: 'date', value: e?.employmentDate },
        { name: 'phone', label: 'profile.phone', value: e?.phone },
        { name: 'email', label: 'auth.email', type: 'email', value: e?.email, validators: [Validators.email] },
        { name: 'address', label: 'employees.address', value: e?.address, wide: true },
        { name: 'emergencyName', label: 'employees.emergency', value: e?.emergencyName },
        { name: 'emergencyPhone', label: 'employees.emergencyPhone', value: e?.emergencyPhone },
        ...(departments.length ? [select('departmentId', 'users.department', e?.departmentId ?? '', departments)] : []),
        ...(users.length ? [select('userId', 'employees.account', e?.userId ?? '', users)] : []),
      ],
      save: (v) => firstValueFrom(e ? http.patch(`/api/v1/employees/${e.id}`, v) : http.post('/api/v1/employees', v)),
    });
  };
}

@Component({
  imports: [...UI, DataTable, Paged],
  template: `
    <app-page-header [heading]="'nav.workforce' | translate">
      @if (auth.can('employees.create')) { <button mat-flat-button type="button" (click)="create()"><mat-icon>person_add</mat-icon>{{ 'employees.new' | translate }}</button> }
    </app-page-header>
    <mat-tab-group>
      <mat-tab [label]="'employees.list' | translate">
        <div class="mt-4"><app-paged [list]="employees"><app-table [rows]="employees.items()" [columns]="columns" /></app-paged></div>
      </mat-tab>
      <mat-tab [label]="'employees.teams' | translate">
        @if (auth.can('employees.update')) { <div class="mt-4"><button mat-stroked-button type="button" (click)="team(null)">{{ 'employees.newTeam' | translate }}</button></div> }
        <mat-card appearance="outlined" class="mt-4"><app-table [rows]="teams.data() ?? []" [columns]="teamColumns" [actions]="teamActions" /></mat-card>
      </mat-tab>
    </mat-tab-group>`,
})
export class WorkforcePage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly translate = inject(TranslateService);
  private readonly form = formOpener();
  private readonly editor = employeeForm();
  private readonly act = actor();
  readonly employees = new PagedList<Employee>('/api/v1/employees');
  readonly teams = new Fetched<Team[]>(() => '/api/v1/teams');
  readonly columns: Column<Employee>[] = [
    { label: 'employees.reference', value: (e) => e.reference },
    { label: 'common.name', value: (e) => e.name, link: (e) => ['/workforce', e.id], avatar: true },
    { label: 'employees.position', value: (e) => e.position },
    { label: 'common.status', value: (e) => this.translate.instant(`employmentStatus.${e.status}`) as string, badge: (e) => e.status },
  ];
  readonly teamColumns: Column<Team>[] = [
    { label: 'common.name', value: (t) => t.name },
    { label: 'employees.leader', value: (t) => t.supervisor },
    { label: 'common.project', value: (t) => t.project },
    { label: 'company.members', value: (t) => t.members.join(', ') },
  ];
  readonly teamActions: RowAction<Team>[] = [
    { icon: 'edit', label: 'common.edit', show: () => this.auth.can('employees.update'), run: (t) => void this.team(t) },
    { icon: 'delete', label: 'common.delete', show: () => this.auth.can('employees.update'),
      run: (t) => void this.act(() => firstValueFrom(this.http.delete(`/api/v1/teams/${t.id}`)), () => this.teams.load()) },
  ];

  constructor() {
    void this.teams.load();
  }

  async create(): Promise<void> {
    if (await this.editor(null)) this.employees.reload();
  }

  async team(t: Team | null): Promise<void> {
    const staff = await firstValueFrom(this.http.get<{ items: Employee[] }>('/api/v1/employees?pageSize=100'));
    const people = staff.items.map((e) => ({ value: e.id, label: e.name }));
    const projects = await firstValueFrom(this.http.get<{ items: { id: string; name: string }[] }>('/api/v1/projects?pageSize=100'));
    const saved = await this.form({
      title: 'employees.newTeam',
      fields: [
        { name: 'name', label: 'common.name', value: t?.name, validators: req, wide: true },
        { name: 'supervisorId', label: 'employees.leader', type: 'select', value: t?.supervisorId ?? '', options: [{ value: '', labelKey: 'common.none' }, ...people] },
        { name: 'projectId', label: 'common.project', type: 'select', value: t?.projectId ?? '',
          options: [{ value: '', labelKey: 'common.none' }, ...projects.items.map((p) => ({ value: p.id, label: p.name }))] },
        { name: 'memberIds', label: 'company.members', type: 'multiselect', value: t?.memberIds ?? [], options: people, wide: true },
      ],
      save: (v) => firstValueFrom(t ? this.http.patch(`/api/v1/teams/${t.id}`, v) : this.http.post('/api/v1/teams', v)),
    });
    if (saved) await this.teams.load();
  }
}

@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-state [loading]="employee.loading() && !employee.data()" [error]="employee.error()" (retry)="employee.load()" />
    @if (employee.data(); as e) {
      <app-page-header [heading]="e.name" [eyebrow]="e.reference">
        <span class="badge" [attr.data-status]="e.status">{{ 'employmentStatus.' + e.status | translate }}</span>
        @if (auth.can('employees.update')) { <button mat-stroked-button type="button" (click)="edit(e)">{{ 'common.edit' | translate }}</button> }
      </app-page-header>
      <mat-card appearance="outlined" class="p-6">
        <dl class="details">
          <div><dt>{{ 'employees.position' | translate }}</dt><dd>{{ e.position || '—' }}</dd></div>
          <div><dt>{{ 'users.department' | translate }}</dt><dd>{{ e.department ?? '—' }}</dd></div>
          <div><dt>{{ 'employees.employed' | translate }}</dt><dd>{{ e.employmentDate ?? '—' }}</dd></div>
          <div><dt>{{ 'profile.phone' | translate }}</dt><dd dir="ltr">{{ e.phone || '—' }}</dd></div>
          <div><dt>{{ 'auth.email' | translate }}</dt><dd>{{ e.email || '—' }}</dd></div>
          @if (e.address !== undefined) { <div><dt>{{ 'employees.address' | translate }}</dt><dd>{{ e.address || '—' }}</dd></div> }
          <div><dt>{{ 'employees.emergency' | translate }}</dt><dd>{{ e.emergencyName || '—' }} {{ e.emergencyPhone }}</dd></div>
          <div><dt>{{ 'nav.projects' | translate }}</dt><dd>@for (p of e.projects; track p.id) { <a class="me-2" [routerLink]="['/projects', p.id]">{{ p.name }}</a> } @empty { — }</dd></div>
        </dl>
      </mat-card>

      @if (auth.can('employees.manage_salary')) {
        <mat-card appearance="outlined" class="mt-4 p-5">
          <h2 class="section">{{ 'employees.pay' | translate }}</h2>
          @if (pay.data()?.compensation; as c) {
            <dl class="details">
              <div><dt>{{ 'employees.monthly' | translate }}</dt><dd>{{ c.monthlySalary | money: c.currency }}</dd></div>
              <div><dt>{{ 'employees.hourly' | translate }}</dt><dd>{{ hourly(c) | money: c.currency }}</dd></div>
              <div><dt>{{ 'employees.multiplier' | translate }}</dt><dd>× {{ c.overtimeMultiplier }}</dd></div>
            </dl>
          }
          <button mat-stroked-button type="button" class="mt-3" (click)="setPay()">{{ 'employees.setPay' | translate }}</button>
        </mat-card>
      }

      <mat-card appearance="outlined" class="mt-4 p-5">
        <h2 class="section">{{ 'employees.certifications' | translate }}</h2>
        @for (c of e.certifications; track c.id) {
          <div class="row"><span class="flex-1">{{ c.name }} <span class="muted">{{ c.issuer }}</span></span><span class="muted text-sm">{{ c.expiresOn }}</span>
            @if (auth.can('employees.update')) { @if (auth.mayUndo()) { <button mat-icon-button type="button" (click)="removeCertification(c.id)" [attr.aria-label]="'common.remove' | translate"><mat-icon>close</mat-icon></button> } }</div>
        } @empty { <app-empty icon="workspace_premium" /> }
        @if (auth.can('employees.update')) { <button mat-button type="button" (click)="addCertification()">{{ 'employees.addCertification' | translate }}</button> }
      </mat-card>

      @if (e.attachments; as files) {
        <mat-card appearance="outlined" class="mt-4 p-5">
          <h2 class="section">{{ 'common.attachments' | translate }}</h2>
          @for (f of files; track f.id) {
            <div class="row"><span class="flex-1 truncate">{{ f.name }}</span>
              <button mat-icon-button type="button" (click)="download(url() + '/attachments/' + f.id, f.name)" [attr.aria-label]="'common.download' | translate"><mat-icon>download</mat-icon></button></div>
          }
          <button mat-button type="button" (click)="file.click()">{{ 'common.upload' | translate }}</button>
          <input #file type="file" hidden (change)="upload(file)" />
        </mat-card>
      }
    }`,
})
export class EmployeePage implements OnInit {
  readonly employeeId = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly editor = employeeForm();
  private readonly act = actor();
  readonly download = downloader();
  readonly url = () => `/api/v1/employees/${this.employeeId()}`;
  readonly employee = new Fetched<EmployeeDetail>(this.url);
  readonly pay = new Fetched<{ compensation: Compensation | null }>(() => `${this.url()}/compensation`);

  ngOnInit(): void {
    void this.employee.load();
    if (this.auth.can('employees.manage_salary')) void this.pay.load();
  }

  async edit(e: EmployeeDetail): Promise<void> {
    if (await this.editor(e)) await this.employee.load();
  }

  /** Pay may have been entered as a day's rate, which then counts. */
  hourly(c: Compensation): string {
    return Number(c.dailyRate) ? (Number(c.dailyRate) / 8).toFixed(3) : c.hourlyRate;
  }

  async setPay(): Promise<void> {
    const c = this.pay.data()?.compensation;
    const saved = await this.form({
      title: 'employees.setPay',
      fields: [
        { name: 'hourlyRate', label: 'employees.hourly', value: c ? this.hourly(c) : '', validators: [...req, Validators.pattern(/^\s*\d{1,12}([.,]\d{1,3})?\s*$/)], wide: true },
        { name: 'monthlySalary', label: 'employees.monthly', value: c?.monthlySalary ?? '0', validators: req },
        { name: 'overtimeMultiplier', label: 'employees.multiplier', type: 'number', value: String(c?.overtimeMultiplier ?? 1.5), validators: req },
      ],
      // Both are kept in step: a day is eight hours.
      save: (v) => {
        const hourlyRate = String(v['hourlyRate']).trim().replace(',', '.');
        return firstValueFrom(this.http.put(`${this.url()}/compensation`, { ...v, hourlyRate, dailyRate: (Number(hourlyRate) * 8).toFixed(3) }));
      },
    });
    if (saved) await this.pay.load();
  }

  async addCertification(): Promise<void> {
    const saved = await this.form({
      title: 'employees.addCertification',
      fields: [
        { name: 'name', label: 'common.name', validators: req, wide: true },
        { name: 'issuer', label: 'employees.issuer' },
        { name: 'expiresOn', label: 'employees.expires', type: 'date' },
      ],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/certifications`, v)),
    });
    if (saved) await this.employee.load();
  }

  async removeCertification(id: string): Promise<void> {
    await this.act(() => firstValueFrom(this.http.delete(`${this.url()}/certifications/${id}`)), () => this.employee.load());
  }

  async upload(element: HTMLInputElement): Promise<void> {
    const file = element.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    element.value = '';
    await this.act(() => firstValueFrom(this.http.post(`${this.url()}/attachments`, body)), () => this.employee.load());
  }
}

@Component({
  imports: [...UI, DataTable],
  template: `
    <app-page-header [heading]="'nav.clients' | translate">
      @if (auth.can('projects.create')) { <button mat-flat-button type="button" (click)="edit(null)"><mat-icon>add</mat-icon>{{ 'clients.new' | translate }}</button> }
    </app-page-header>
    <app-state [loading]="clients.loading()" [error]="clients.error()" (retry)="clients.load()" />
    <mat-card appearance="outlined"><app-table [rows]="clients.data() ?? []" [columns]="columns" [actions]="actions" /></mat-card>`,
})
export class ClientsPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  readonly clients = new Fetched<ClientRecord[]>(() => '/api/v1/clients');
  readonly columns: Column<ClientRecord>[] = [
    { label: 'common.name', value: (c) => c.name, avatar: true },
    { label: 'clients.contact', value: (c) => c.contactName },
    { label: 'auth.email', value: (c) => c.email },
    { label: 'profile.phone', value: (c) => c.phone },
  ];
  readonly actions: RowAction<ClientRecord>[] = [{ icon: 'edit', label: 'common.edit', show: () => this.auth.can('projects.update'), run: (c) => void this.edit(c) }];

  constructor() {
    void this.clients.load();
  }

  async edit(c: ClientRecord | null): Promise<void> {
    const saved = await this.form({
      title: 'clients.new',
      fields: [
        { name: 'name', label: 'common.name', value: c?.name, validators: req, wide: true },
        { name: 'contactName', label: 'clients.contact', value: c?.contactName },
        { name: 'email', label: 'auth.email', type: 'email', value: c?.email, validators: [Validators.email] },
        { name: 'phone', label: 'profile.phone', value: c?.phone },
        { name: 'taxId', label: 'company.taxId', value: c?.taxId },
        { name: 'address', label: 'company.address', value: c?.address, wide: true },
      ],
      save: (v) => firstValueFrom(c ? this.http.patch(`/api/v1/clients/${c.id}`, v) : this.http.post('/api/v1/clients', v)),
    });
    if (saved) await this.clients.load();
  }
}
