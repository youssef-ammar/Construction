import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { AuthService } from '../core/auth.service';
import { LanguageService } from '../core/language.service';
import { Overview, PendingItem, Summary, Urgent } from '../core/operations';
import { DataTable, Column, Fetched } from '../shared/data';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';

type Preset = 'WEEK' | 'MONTH' | 'LAST_MONTH' | 'YEAR' | 'CUSTOM';
const iso = (d: Date) => new Intl.DateTimeFormat('en-CA').format(d);

/** The dates a preset stands for today. Weeks start on Monday. */
export function periodOf(preset: Exclude<Preset, 'CUSTOM'>, now = new Date()): { from: string; to: string } {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (preset === 'WEEK') return { from: iso(new Date(y, m, d - ((now.getDay() + 6) % 7))), to: iso(now) };
  if (preset === 'LAST_MONTH') return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
  return { from: iso(new Date(y, preset === 'YEAR' ? 0 : m, 1)), to: iso(now) };
}

interface Alert { icon: string; title: string; detail: string; amount: string | null; link: string[]; late: boolean }
const OUT_ICON = { SUPPLIERS: 'local_shipping', SUBCONTRACTORS: 'handyman', EMPLOYEES: 'engineering', OTHER: 'more_horiz' } as const;

/** What came in, what went out and what cannot wait. Everything else has its own screen. */
@Component({
  imports: [...UI, RouterLink, DatePipe, MoneyPipe],
  template: `
    <app-page-header [heading]="'nav.dashboard' | translate" [subtitle]="(greeting | translate) + ' ' + (auth.me()?.firstName ?? '') + ' · ' + todayLabel()" />

    @if (seesMoney) {
      <div class="filters">
        <div class="chips" role="group" [attr.aria-label]="'overview.period' | translate">
          @for (p of presets; track p) {
            <button type="button" [class.on]="preset() === p" [attr.aria-pressed]="preset() === p" (click)="choose(p)">{{ 'overview.' + p | translate }}</button>
          }
        </div>
        @if (preset() === 'CUSTOM') {
          <mat-form-field><mat-label>{{ 'common.from' | translate }}</mat-label><input matInput type="date" #from [value]="period().from" [max]="period().to" (change)="between(from.value, period().to)" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'common.to' | translate }}</mat-label><input matInput type="date" #to [value]="period().to" [min]="period().from" (change)="between(period().from, to.value)" /></mat-form-field>
        }
      </div>
      <app-state [loading]="money.loading() && !money.data()" [error]="money.error()" (retry)="money.load()" />
      @if (money.data(); as m) {
        <div class="flow" [class.busy]="money.loading()">
          <div class="flow-in"><mat-icon aria-hidden="true">south_west</mat-icon><span>{{ 'overview.in' | translate }}</span><b>{{ m.in.total | money: m.currency }}</b></div>
          <div class="flow-out"><mat-icon aria-hidden="true">north_east</mat-icon><span>{{ 'overview.out' | translate }}</span><b>{{ m.out.total | money: m.currency }}</b></div>
          <div class="flow-net"><mat-icon aria-hidden="true">drag_handle</mat-icon><span>{{ 'overview.net' | translate }}</span><b [class.error-text]="m.balance.startsWith('-')">{{ m.balance | money: m.currency }}</b></div>
        </div>
      }
    }

    <app-state [loading]="summary.loading() && !summary.data()" [error]="summary.error()" (retry)="summary.load()" />
    <mat-card appearance="outlined" class="urgent mt-4 p-5">
      <div class="flex items-baseline justify-between gap-3"><h2 class="section">{{ 'overview.urgent' | translate }}</h2><span class="muted text-xs">{{ 'overview.asOfToday' | translate }}</span></div>
      @for (a of alerts(); track $index) {
        <a class="alert-row" [class.late]="a.late" [routerLink]="a.link">
          <mat-icon aria-hidden="true">{{ a.icon }}</mat-icon>
          <span class="min-w-0 flex-1"><b>{{ a.title }}</b>@if (a.detail) { <small>{{ a.detail }}</small> }</span>
          @if (a.amount) { <strong>{{ a.amount | money: currency() }}</strong> }
          <mat-icon class="flip" aria-hidden="true">chevron_right</mat-icon>
        </a>
      } @empty {
        @if (ready()) { <p class="empty"><mat-icon aria-hidden="true">task_alt</mat-icon><span>{{ 'overview.nothing' | translate }}</span></p> }
      }
      @if (money.data()?.more; as more) { <a class="mt-3 inline-block text-sm" routerLink="/treasury">{{ 'overview.more' | translate: { n: more } }}</a> }
    </mat-card>

    @if (money.data(); as m) {
      <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'overview.inFrom' | translate }}</h2>
          @for (p of incoming(); track p.key) {
            <div class="bar-row"><div><span>@if (p.id) { <a [routerLink]="['/projects', p.id, 'money']">{{ p.name }}</a> } @else { {{ p.name }} }</span><b>{{ p.total | money: m.currency }}</b></div>
              <div class="meter in"><span [style.width.%]="share(p.total, m.in.total)"></span></div></div>
          } @empty { <app-empty icon="south_west" /> }
        </mat-card>
        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'overview.outTo' | translate }}</h2>
          @for (k of m.out.kinds; track k.kind) {
            <div class="bar-row"><div><span class="flex items-center gap-2"><mat-icon class="muted" aria-hidden="true">{{ outIcon[k.kind] }}</mat-icon>{{ 'overview.' + k.kind | translate }}</span><b>{{ k.total | money: m.currency }}</b></div>
              <div class="meter"><span [style.width.%]="share(k.total, m.out.total)"></span></div></div>
          }
        </mat-card>
      </div>
    } @else if (summary.data(); as s) {
      <mat-card appearance="outlined" class="mt-4 p-5">
        <h2 class="section">{{ 'dashboard.deadlines' | translate }}</h2>
        @for (d of s.deadlines; track $index) {
          <div class="row">
            <div class="date-chip"><b>{{ d.date | date: 'd' }}</b><span>{{ d.date | date: 'MMM' }}</span></div>
            <div class="min-w-0 flex-1"><div class="row-title truncate">{{ d.title }}</div><a class="text-sm" [routerLink]="['/projects', d.projectId]">{{ d.project }}</a></div>
          </div>
        } @empty { <app-empty icon="event_available" /> }
      </mat-card>
    }`,
})
export class DashboardPage {
  readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);
  private readonly lang = toSignal(this.translate.onLangChange);
  private readonly language = inject(LanguageService);
  private readonly today = new Date();
  readonly seesMoney = this.auth.can('payments.view');
  readonly presets: Preset[] = ['WEEK', 'MONTH', 'LAST_MONTH', 'YEAR', 'CUSTOM'];
  readonly preset = signal<Preset>('MONTH');
  readonly period = signal(periodOf('MONTH'));
  readonly summary = new Fetched<Summary>(() => '/api/v1/dashboard');
  readonly money = new Fetched<Overview>(() => `/api/v1/dashboard/overview?from=${this.period().from}&to=${this.period().to}`);
  readonly outIcon = OUT_ICON;
  readonly todayLabel = computed(() => new Intl.DateTimeFormat(this.language.current(), { dateStyle: 'full' }).format(this.today));
  readonly greeting = this.today.getHours() < 12 ? 'hero.morning' : this.today.getHours() < 18 ? 'hero.afternoon' : 'hero.evening';
  readonly currency = computed(() => this.money.data()?.currency ?? 'TND');
  readonly ready = computed(() => !!this.summary.data() && (!this.seesMoney || !!this.money.data()));

  /** The largest projects by name; the rest and money without a project share a line. */
  readonly incoming = computed(() => {
    this.lang();
    const m = this.money.data();
    if (!m) return [];
    const [top, rest] = [m.in.projects.slice(0, 5), m.in.projects.slice(5)];
    const other = rest.reduce((total, p) => total + Number(p.total), Number(m.in.other));
    return [
      ...top.map((p) => ({ key: p.id, id: p.id, name: p.name, total: p.total })),
      ...(other ? [{ key: 'other', id: null, name: this.word(rest.length ? 'overview.otherProjects' : 'overview.noProject'), total: other.toFixed(3) }] : []),
    ];
  });

  /** Money first, then work: one line each, and each line opens the screen where it is dealt with. */
  readonly alerts = computed<Alert[]>(() => {
    this.lang();
    const s = this.summary.data();
    const count = (n: number | undefined, icon: string, key: string, link: string[], late: boolean): Alert[] =>
      n ? [{ icon, title: this.word(`overview.${key}`, { n }), detail: '', amount: null, link, late }] : [];
    const over = (s?.money ?? []).filter((p) => p.overBudget && Number(p.budget));
    return [
      ...(this.money.data()?.urgent ?? []).map((u) => this.moneyAlert(u)),
      ...over.map((p): Alert => ({ icon: 'trending_up', title: this.word('overview.overBudget', { name: p.name }), detail: '', amount: null, link: ['/projects', p.id, 'money'], late: true })),
      ...count(s?.projects.delayed, 'running_with_errors', 'delayed', ['/projects'], true),
      ...count(s?.overdueTasks, 'alarm', 'tasks', ['/my-work'], true),
      ...count(s?.pending, 'fact_check', 'approvals', ['/approvals'], false),
    ];
  });

  constructor() {
    if (this.seesMoney) void this.money.load();
    void this.summary.load();
  }

  choose(preset: Preset): void {
    this.preset.set(preset);
    if (preset !== 'CUSTOM') this.show(periodOf(preset));
  }

  /** A cleared field, or an end before the start, waits for the other date. */
  between(from: string, to: string): void {
    if (from && to && from <= to) this.show({ from, to });
  }

  /** For the bar only. */
  share(part: string, total: string): number {
    return Number(total) ? (Number(part) / Number(total)) * 100 : 0;
  }

  private show(period: { from: string; to: string }): void {
    this.period.set(period);
    void this.money.load();
  }

  private moneyAlert(u: Urgent): Alert {
    const day = u.date && new Intl.DateTimeFormat(this.language.current(), { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${u.date}T00:00:00Z`));
    const icon = { SHORTFALL: 'warning', WAGES: 'engineering', PAY: 'north_east', RECEIVE: 'south_west', COLLECT: 'request_quote' }[u.kind];
    const link = u.kind === 'WAGES' ? ['/payroll'] : u.kind === 'COLLECT' ? ['/projects', u.projectId!, 'works'] : u.projectId ? ['/projects', u.projectId, 'money'] : u.kind === 'SHORTFALL' ? ['/treasury'] : ['/finance'];
    const detail = u.kind === 'SHORTFALL' ? 'shortfallOn' : u.date ? (u.late ? 'lateSince' : 'dueOn') : '';
    return {
      icon, link, late: u.late, amount: u.amount,
      title: this.word(`overview.${u.kind}`, { name: u.label ?? '' }).replace(/[ :]+$/, ''),
      detail: detail && this.word(`overview.${detail}`, { date: day }),
    };
  }

  private word(key: string, values?: object): string {
    return this.translate.instant(key, values) as string;
  }
}

@Component({
  imports: [...UI, DataTable],
  template: `
    <app-page-header [heading]="'nav.approvals' | translate" />
    <app-state [loading]="items.loading()" [error]="items.error()" (retry)="items.load()" />
    @if (items.data(); as rows) { <mat-card appearance="outlined"><app-table [rows]="rows" [columns]="columns" /></mat-card> }`,
})
export class ApprovalsPage {
  private readonly translate = inject(TranslateService);
  readonly auth = inject(AuthService);
  readonly items = new Fetched<PendingItem[]>(() => '/api/v1/approvals');
  /** Each item opens the screen where its context is visible and the decision is made. */
  readonly columns: Column<PendingItem>[] = [
    { label: 'common.name', value: (r) => this.title(r), link: (r) => this.target(r) },
    { label: 'report.kind', value: (r) => this.translate.instant(`approvalType.${r.type}`) as string },
    { label: 'report.author', value: (r) => r.by },
  ];

  constructor() {
    void this.items.load();
  }

  /** The API sends codes and dates; the wording belongs to the reader's language. */
  private title(item: PendingItem): string {
    if (item.type === 'leave') return item.title.replace(/^[A-Z]+/, (code) => this.translate.instant(`leaveType.${code}`) as string);
    if (item.type === 'timesheet') return `${this.translate.instant('timesheet.week') as string} ${item.title}`;
    return item.title;
  }

  private target(item: PendingItem): string[] {
    if (item.type === 'leave' || item.type === 'timesheet') return ['/time'];
    const project = ['/projects', item.projectId!];
    if (item.type === 'daily_report') return [...project, 'reports', item.id];
    return [...project, item.type === 'task' ? 'tasks' : 'plan'];
  }
}
