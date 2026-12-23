import { HttpClient } from '@angular/common/http';
import { Component, OnInit, inject, input, signal } from '@angular/core';
import { Validators } from '@angular/forms';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { NotifyService } from '../core/notify.service';
import { ATTENDANCE, AttendanceSheet, Employee } from '../core/operations';
import { Column, DataTable, Fetched, RowAction, actor } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';

/** Employees assigned to a project. */
@Component({
  selector: 'app-assigned',
  imports: [...UI, DataTable],
  template: `
    <mat-card appearance="outlined" class="mt-4 p-4">
      <div class="flex items-center justify-between"><h2 class="section">{{ 'employees.assigned' | translate }}</h2>
        @if (auth.can('projects.assign', projectId())) { <button mat-stroked-button type="button" (click)="assign()">{{ 'employees.assign' | translate }}</button> }</div>
      <app-table [rows]="employees.data() ?? []" [columns]="columns" [actions]="actions" />
    </mat-card>`,
})
export class AssignedView implements OnInit {
  readonly projectId = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly act = actor();
  private readonly notify = inject(NotifyService);
  readonly employees = new Fetched<Employee[]>(() => `/api/v1/projects/${this.projectId()}/employees`);
  readonly columns: Column<Employee>[] = [
    { label: 'employees.reference', value: (e) => e.reference },
    { label: 'common.name', value: (e) => e.name },
    { label: 'employees.position', value: (e) => e.position },
    { label: 'profile.phone', value: (e) => e.phone },
  ];
  readonly actions: RowAction<Employee>[] = [{
    icon: 'person_remove', label: 'common.remove', show: () => this.auth.can('projects.assign', this.projectId()),
    run: (e) => void this.act(() => firstValueFrom(this.http.delete(`/api/v1/projects/${this.projectId()}/employees/${e.id}`)), () => this.employees.load()),
  }];

  ngOnInit(): void {
    void this.employees.load();
  }

  async assign(): Promise<void> {
    const url = `/api/v1/projects/${this.projectId()}`;
    let options: { id: string; name: string }[] = [];
    try {
      options = await firstValueFrom(this.http.get<{ id: string; name: string }[]>(`${url}/employee-options`));
    } catch (e) {
      this.notify.error(e);
      return;
    }
    const saved = await this.form({
      title: 'employees.assign',
      fields: [{ name: 'employeeId', label: 'employees.employee', type: 'select', validators: [Validators.required], wide: true, options: options.map((o) => ({ value: o.id, label: o.name })) }],
      save: (v) => firstValueFrom(this.http.post(`${url}/employees`, v)),
    });
    if (saved) await this.employees.load();
  }
}

interface Draft { employeeId: string; name: string; self: boolean; status: string; hours: number; overtimeHours: number; note: string; touched: boolean }

@Component({
  selector: 'app-attendance',
  imports: [...UI],
  template: `
    <div class="filters">
      <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'common.date' | translate }}</mat-label><input matInput type="date" #d [value]="date()" (change)="load(d.value)" /></mat-form-field>
      @if (canRecord() && sheet.data()?.phases?.length) {
        <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'attendance.phase' | translate }}</mat-label>
          <mat-select [value]="phaseId()" (selectionChange)="phaseId.set($event.value)">
            <mat-option value="">{{ 'common.none' | translate }}</mat-option>
            @for (p of sheet.data()!.phases; track p.id) { <mat-option [value]="p.id">{{ p.name }}</mat-option> }
          </mat-select></mat-form-field>
      }
      @if (canRecord()) { <button mat-stroked-button type="button" (click)="allPresent()">{{ 'attendance.allPresent' | translate }}</button> }
      @if (canRecord()) { <button mat-flat-button type="button" (click)="save()" [disabled]="!dirty()">{{ 'attendance.saveDay' | translate }}</button> }
    </div>
    <app-state [loading]="sheet.loading()" [error]="sheet.error()" [empty]="!rows().length" (retry)="load(date())" />
    <mat-card appearance="outlined">
      @for (r of rows(); track r.employeeId) {
        <div class="row flex-wrap px-4">
          <span class="min-w-40 flex-1">{{ r.name }}</span>
          <select [value]="r.status" (change)="set(r, 'status', $any($event.target).value)" [disabled]="!canRecord() || r.self" [attr.aria-label]="'common.status' | translate">
            <option value="">—</option>
            @for (s of statuses; track s) { <option [value]="s" [selected]="s === r.status">{{ 'attendanceStatus.' + s | translate }}</option> }
          </select>
          <label class="text-sm">{{ 'attendance.hours' | translate }}
            <input class="num" type="number" min="0" max="24" step="0.5" [value]="r.hours" (change)="set(r, 'hours', +$any($event.target).value)" [disabled]="!canRecord() || r.self" /></label>
          <label class="text-sm">{{ 'attendance.overtime' | translate }}
            <input class="num" type="number" min="0" max="24" step="0.5" [value]="r.overtimeHours" (change)="set(r, 'overtimeHours', +$any($event.target).value)" [disabled]="!canRecord() || r.self" /></label>
        </div>
      }
    </mat-card>`,
  styles: `select, .num { font: inherit; color: inherit; background: var(--mat-sys-surface); border: 1px solid var(--mat-sys-outline); border-radius: 4px; padding: 4px 6px; } .num { width: 5rem; margin-inline-start: 4px; }`,
})
export class AttendanceView implements OnInit {
  readonly projectId = input.required<string>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly act = actor();
  readonly translate = inject(TranslateService);
  readonly statuses = ATTENDANCE;
  readonly date = signal('');
  readonly rows = signal<Draft[]>([]);
  readonly phaseId = signal('');
  readonly sheet = new Fetched<AttendanceSheet>(() => `/api/v1/projects/${this.projectId()}/attendance${this.date() ? '?date=' + this.date() : ''}`);

  ngOnInit(): void {
    void this.load('');
  }

  canRecord = () => this.auth.can('attendance.create', this.projectId());
  dirty = () => this.rows().some((r) => r.touched && r.status);

  async load(date: string): Promise<void> {
    this.date.set(date);
    await this.sheet.load();
    const data = this.sheet.data();
    if (!data) return;
    this.date.set(data.date);
    this.rows.set(data.rows.map((r) => ({
      employeeId: r.employeeId, name: r.name, self: r.self, touched: false, status: r.record?.status ?? '',
      hours: r.record?.hours ?? 8, overtimeHours: r.record?.overtimeHours ?? 0, note: r.record?.note ?? '',
    })));
  }

  set(row: Draft, key: 'status' | 'hours' | 'overtimeHours', value: string | number): void {
    this.rows.update((rows) => rows.map((r) => (r.employeeId === row.employeeId ? { ...r, [key]: value, touched: true } : r)));
  }

  /** Marks everyone not yet recorded as present for a standard day. */
  allPresent(): void {
    this.rows.update((rows) => rows.map((r) => (r.self || r.status ? r : { ...r, status: 'PRESENT', touched: true })));
  }

  /** Only rows the user changed are sent, so untouched records are not rewritten. */
  async save(): Promise<void> {
    const entries = this.rows().filter((r) => r.touched && r.status).map(({ employeeId, status, hours, overtimeHours, note }) => ({
      employeeId, status, note, ...(this.phaseId() && { phaseId: this.phaseId() }), hours: status === 'PRESENT' ? hours : 0, overtimeHours: status === 'PRESENT' ? overtimeHours : 0,
    }));
    await this.act(() => firstValueFrom(this.http.put(`/api/v1/projects/${this.projectId()}/attendance`, { date: this.date(), entries })), () => this.load(this.date()));
  }
}
