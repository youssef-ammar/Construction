import { PagedList } from '../shared/paged-list';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { Leave, MyWork, Timesheet } from '../core/operations';
import { Column, DataTable, Fetched, Paged, RowAction, actor } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';

const req = [Validators.required];
const LEAVE_TYPES = ['ANNUAL', 'SICK', 'UNPAID', 'OTHER'];
const mondayOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

function leaveForm() {
  const http = inject(HttpClient);
  const form = formOpener();
  return () => form({
    title: 'leave.new',
    fields: [
      { name: 'type', label: 'leave.type', type: 'select', value: 'ANNUAL', validators: req, wide: true, options: LEAVE_TYPES.map((t) => ({ value: t, labelKey: `leaveType.${t}` })) },
      { name: 'startDate', label: 'common.from', type: 'date', validators: req },
      { name: 'endDate', label: 'common.to', type: 'date', validators: req },
      { name: 'reason', label: 'common.reason', type: 'textarea', wide: true },
    ],
    save: (v) => firstValueFrom(http.post('/api/v1/leave-requests', v)),
  });
}

@Component({
  imports: [...UI, DataTable, Paged],
  template: `
    <app-page-header [heading]="'nav.time' | translate" />
    <mat-tab-group>
      <mat-tab [label]="'leave.title' | translate">
        <div class="mt-4"><app-paged [list]="leave"><app-table [rows]="leave.items()" [columns]="leaveColumns" [actions]="leaveActions" /></app-paged></div>
      </mat-tab>
      <mat-tab [label]="'timesheet.title' | translate">
        <div class="mt-4"><app-paged [list]="sheets"><app-table [rows]="sheets.items()" [columns]="sheetColumns" [actions]="sheetActions" /></app-paged></div>
      </mat-tab>
    </mat-tab-group>`,
})
export class TimePage {
  private readonly http = inject(HttpClient);
  private readonly translate = inject(TranslateService);
  private readonly form = formOpener();
  private readonly act = actor();
  readonly leave = new PagedList<Leave>('/api/v1/leave-requests');
  readonly sheets = new PagedList<Timesheet>('/api/v1/timesheets');

  private label = (key: string) => this.translate.instant(key) as string;

  readonly leaveColumns: Column<Leave>[] = [
    { label: 'employees.employee', value: (l) => l.employee, avatar: true },
    { label: 'leave.type', value: (l) => this.label(`leaveType.${l.type}`) },
    { label: 'common.from', value: (l) => l.startDate },
    { label: 'common.to', value: (l) => l.endDate },
    { label: 'common.status', value: (l) => this.label(`reviewStatus.${l.status}`), badge: (l) => l.status },
    { label: 'common.note', value: (l) => l.decisionNote ?? l.reason },
  ];
  readonly leaveActions: RowAction<Leave>[] = [
    { icon: 'check', label: 'common.approve', show: (l) => l.canDecide, run: (l) => void this.decide(`leave-requests/${l.id}`, true, () => this.leave.reload()) },
    { icon: 'close', label: 'common.reject', show: (l) => l.canDecide, run: (l) => void this.decide(`leave-requests/${l.id}`, false, () => this.leave.reload()) },
    { icon: 'undo', label: 'common.cancel', show: (l) => l.mine && l.status === 'PENDING',
      run: (l) => void this.act(() => firstValueFrom(this.http.post(`/api/v1/leave-requests/${l.id}/cancel`, {})), () => this.leave.reload()) },
  ];
  readonly sheetColumns: Column<Timesheet>[] = [
    { label: 'employees.employee', value: (s) => s.employee, avatar: true },
    { label: 'timesheet.week', value: (s) => s.weekStart },
    { label: 'attendance.hours', value: (s) => s.hours },
    { label: 'common.project', value: (s) => [...new Set(s.entries.map((e) => e.project))].join(', ') },
    { label: 'common.status', value: (s) => this.label(`sheetStatus.${s.status}`), badge: (s) => s.status },
  ];
  readonly sheetActions: RowAction<Timesheet>[] = [
    { icon: 'check', label: 'common.approve', show: (s) => s.canDecide, run: (s) => void this.decide(`timesheets/${s.id}`, true, () => this.sheets.reload()) },
    { icon: 'close', label: 'common.reject', show: (s) => s.canDecide, run: (s) => void this.decide(`timesheets/${s.id}`, false, () => this.sheets.reload()) },
  ];

  private async decide(path: string, approve: boolean, reload: () => unknown): Promise<void> {
    const url = `/api/v1/${path}/decision`;
    if (approve) {
      await this.act(() => firstValueFrom(this.http.post(url, { approve })), reload);
      return;
    }
    const saved = await this.form({
      title: 'common.reject',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: req, wide: true }],
      save: (v) => firstValueFrom(this.http.post(url, { approve, ...v })),
    });
    if (saved) reload();
  }
}

interface Line { projectId: string; taskId: string; phaseId: string | null; date: string; hours: number; overtimeHours: number }

@Component({
  imports: [...UI, RouterLink, DatePipe],
  template: `
    <app-page-header [heading]="'nav.mywork' | translate" />
    <app-state [loading]="work.loading() && !work.data()" [error]="work.error()" (retry)="work.load()" />

    <mat-card appearance="outlined" class="mb-4 p-5">
      <h2 class="section">{{ 'work.tasks' | translate }}</h2>
      @for (t of tasks.data(); track t.id) {
        <div class="row"><a class="flex-1" [routerLink]="['/projects', t.projectId, 'tasks']">{{ t.title }}</a><span class="muted">{{ t.project }}</span>
          <span class="badge" [attr.data-status]="t.status">{{ 'taskStatus.' + t.status | translate }}</span><span class="muted text-sm">{{ t.dueDate }}</span></div>
      } @empty { <app-empty icon="task_alt" /> }
    </mat-card>

    @if (work.data(); as w) {
      @if (!w.employee) { <p class="notice info"><mat-icon aria-hidden="true">info</mat-icon>{{ 'work.noEmployee' | translate }}</p> }
      @else {
        <div class="grid gap-4 lg:grid-cols-2">
          <mat-card appearance="outlined" class="p-5">
            <h2 class="section">{{ 'projects.attendance' | translate }}</h2>
            @if (w.openCheckIn; as open) {
              <p>{{ 'attendance.since' | translate }} {{ open.since | date: 'short' }} · {{ open.project }}</p>
              <button mat-flat-button type="button" (click)="checkOut()">{{ 'attendance.checkOut' | translate }}</button>
            } @else {
              @for (p of w.projects; track p.id) {
                <div class="row"><span class="flex-1">{{ p.name }}</span><button mat-stroked-button type="button" (click)="checkIn(p.id)">{{ 'attendance.checkIn' | translate }}</button></div>
              }
            }
            <h3 class="section mt-4">{{ 'attendance.recent' | translate }}</h3>
            @for (a of w.attendance; track $index) {
              <div class="row text-sm"><span>{{ a.date }}</span><span class="flex-1">{{ a.project }}</span><span>{{ 'attendanceStatus.' + a.status | translate }}</span><span>{{ a.hours }} h</span></div>
            }
            <button mat-button type="button" (click)="requestLeave()">{{ 'leave.new' | translate }}</button>
          </mat-card>

          <mat-card appearance="outlined" class="p-5">
            <h2 class="section">{{ 'timesheet.mine' | translate }}</h2>
            <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'timesheet.week' | translate }}</mat-label>
              <input matInput type="date" #week [value]="weekStart()" (change)="selectWeek(week.value)" /></mat-form-field>
            @if (sheet(); as s) {
              <p><span class="badge" [attr.data-status]="s.status">{{ 'sheetStatus.' + s.status | translate }}</span> <span class="error-text">{{ s.rejectionReason }}</span></p>
            }
            @for (l of lines(); track $index) {
              <div class="row text-sm"><span>{{ l.date }}</span><span class="flex-1">{{ projectName(w, l.projectId) }} {{ taskName(w, l.taskId) }}</span>
                <span>{{ l.hours }} + {{ l.overtimeHours }} h</span>
                @if (editable()) { <button mat-icon-button type="button" (click)="removeLine($index)" [attr.aria-label]="'common.remove' | translate"><mat-icon>close</mat-icon></button> }</div>
            }
            @if (editable()) {
              <div class="mt-3 flex flex-wrap gap-2">
                <button mat-stroked-button type="button" (click)="addLine(w)">{{ 'timesheet.addLine' | translate }}</button>
                <button mat-flat-button type="button" (click)="save(false)">{{ 'timesheet.saveDraft' | translate }}</button>
                <button mat-stroked-button type="button" (click)="save(true)" [disabled]="!lines().length">{{ 'common.submit' | translate }}</button>
              </div>
            }
          </mat-card>
        </div>
      }
    }`,
})
export class MyWorkPage {
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly act = actor();
  private readonly leaveDialog = leaveForm();
  readonly work = new Fetched<MyWork>(() => '/api/v1/me/work');
  readonly tasks = new Fetched<{ id: string; projectId: string; title: string; project: string; status: string; dueDate: string | null }[]>(() => '/api/v1/me/tasks');
  private readonly sheets = new Fetched<{ items: Timesheet[] }>(() => `/api/v1/timesheets?mine=true&weekStart=${this.weekStart()}`);
  readonly weekStart = signal(mondayOf(new Date().toISOString().slice(0, 10)));
  readonly lines = signal<Line[]>([]);
  readonly sheet = computed(() => this.sheets.data()?.items.find((s) => s.weekStart === this.weekStart()) ?? null);
  readonly editable = computed(() => !this.sheet() || ['DRAFT', 'REJECTED'].includes(this.sheet()!.status));

  constructor() {
    void this.work.load();
    void this.tasks.load();
    void this.loadSheets();
  }

  projectName = (w: MyWork, id: string) => w.projects.find((p) => p.id === id)?.name ?? '';
  taskName = (w: MyWork, id: string) => w.tasks.find((t) => t.id === id)?.title ?? '';

  selectWeek(day: string): void {
    if (!day) return;
    this.weekStart.set(mondayOf(day));
    this.lines.set([]); // never carry one week's lines into another while loading
    void this.loadSheets();
  }

  removeLine(index: number): void {
    this.lines.update((lines) => lines.filter((_, i) => i !== index));
  }

  async addLine(w: MyWork): Promise<void> {
    await this.form({
      title: 'timesheet.addLine',
      fields: [
        { name: 'projectId', label: 'common.project', type: 'select', validators: req, value: w.projects[0]?.id, options: w.projects.map((p) => ({ value: p.id, label: p.name })) },
        { name: 'taskId', label: 'timesheet.task', type: 'select', value: '', options: [{ value: '', labelKey: 'common.none' }, ...w.tasks.map((t) => ({ value: t.id, label: t.title }))] },
        { name: 'phaseId', label: 'tasks.phase', type: 'select', value: '',
          options: [{ value: '', labelKey: 'common.none' }, ...w.phases.map((p) => ({ value: p.id, label: `${this.projectName(w, p.projectId)} · ${p.name}` }))] },
        { name: 'date', label: 'common.date', type: 'date', validators: req, value: this.weekStart() },
        { name: 'hours', label: 'attendance.hours', type: 'number', validators: req, value: '8' },
        { name: 'overtimeHours', label: 'attendance.overtime', type: 'number', validators: req, value: '0' },
      ],
      // Kept on screen until the week is saved.
      save: async (v) => {
        const line: Line = {
          projectId: String(v['projectId']), taskId: String(v['taskId'] ?? ''), phaseId: String(v['phaseId'] ?? '') || null, date: String(v['date']),
          hours: Number(v['hours']), overtimeHours: Number(v['overtimeHours']),
        };
        this.lines.update((lines) => [...lines, line]);
      },
    });
  }

  async save(submit: boolean): Promise<void> {
    await this.act(async () => {
      const entries = this.lines().map((l) => ({ ...l, taskId: l.taskId || null }));
      const { id } = await firstValueFrom(this.http.put<{ id: string }>('/api/v1/me/timesheet', { weekStart: this.weekStart(), entries }));
      if (submit) await firstValueFrom(this.http.post(`/api/v1/timesheets/${id}/submit`, {}));
    }, () => this.loadSheets());
  }

  async checkIn(projectId: string): Promise<void> {
    await this.act(() => firstValueFrom(this.http.post('/api/v1/me/check-in', { projectId })), () => this.work.load());
  }

  async checkOut(): Promise<void> {
    await this.act(() => firstValueFrom(this.http.post('/api/v1/me/check-out', {})), () => this.work.load());
  }

  async requestLeave(): Promise<void> {
    await this.leaveDialog();
  }

  private async loadSheets(): Promise<void> {
    await this.sheets.load();
    this.showSheet();
  }

  private showSheet(): void {
    this.lines.set(this.sheet()?.entries.map((e) => ({
      projectId: e.projectId, taskId: e.taskId ?? '', phaseId: e.phaseId, date: e.date, hours: e.hours, overtimeHours: e.overtimeHours,
    })) ?? []);
  }
}
