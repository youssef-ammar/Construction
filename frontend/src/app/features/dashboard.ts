import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { AuthService } from '../core/auth.service';
import { PendingItem, Summary } from '../core/operations';
import { BarChart } from '../shared/bar-chart';
import { DataTable, Column, Fetched } from '../shared/data';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';

@Component({
  imports: [...UI, RouterLink, DatePipe, DecimalPipe, BarChart, MoneyPipe],
  template: `
    <app-page-header [heading]="'nav.dashboard' | translate" [subtitle]="'dashboard.subtitle' | translate" />
    <app-state [loading]="summary.loading()" [error]="summary.error()" (retry)="summary.load()" />
    @if (summary.data(); as s) {
      <div class="grid grid-cols-2 gap-4 md:grid-cols-4">
        <a class="tile" routerLink="/projects"><span class="icon-tile"><mat-icon>apartment</mat-icon></span><span class="muted">{{ 'dashboard.total' | translate }}</span><b>{{ s.projects.total }}</b></a>
        <div class="tile" data-status="ACTIVE"><span class="icon-tile"><mat-icon>play_circle</mat-icon></span><span class="muted">{{ 'dashboard.active' | translate }}</span><b>{{ s.projects.active }}</b></div>
        <div class="tile" data-status="COMPLETED"><span class="icon-tile"><mat-icon>task_alt</mat-icon></span><span class="muted">{{ 'dashboard.completed' | translate }}</span><b>{{ s.projects.completed }}</b></div>
        <div class="tile" [attr.data-status]="s.projects.delayed ? 'DELAYED' : null"><span class="icon-tile"><mat-icon>running_with_errors</mat-icon></span><span class="muted">{{ 'dashboard.delayed' | translate }}</span><b>{{ s.projects.delayed }}</b></div>
        <a class="tile" routerLink="/approvals" [attr.data-status]="s.pending ? 'PENDING' : null"><span class="icon-tile"><mat-icon>fact_check</mat-icon></span><span class="muted">{{ 'dashboard.pending' | translate }}</span><b>{{ s.pending }}</b></a>
        <div class="tile" [attr.data-status]="s.overdueTasks ? 'DELAYED' : null"><span class="icon-tile"><mat-icon>alarm</mat-icon></span><span class="muted">{{ 'dashboard.overdue' | translate }}</span><b>{{ s.overdueTasks }}</b></div>
        @if (s.activeEmployees !== undefined) { <div class="tile"><span class="icon-tile"><mat-icon>engineering</mat-icon></span><span class="muted">{{ 'dashboard.employees' | translate }}</span><b>{{ s.activeEmployees }}</b></div> }
        @for (b of s.approvedBudgets; track b.currency) { <div class="tile"><span class="icon-tile"><mat-icon>account_balance_wallet</mat-icon></span><span class="muted">{{ 'dashboard.budgets' | translate }}</span><b>{{ b.total | money: b.currency }}</b></div> }
      </div>

      @if (s.money; as money) {
        <mat-card appearance="outlined" class="mt-4">
          <h2 class="section m-0 px-4 py-4">{{ 'money.where' | translate }}</h2>
          <div class="table-scroll">
            <table class="data">
              <thead><tr>
                @for (h of ['common.project', 'money.budget', 'money.spent', 'money.used', 'money.received']; track h) { <th scope="col">{{ h | translate }}</th> }
              </tr></thead>
              <tbody>
                @for (p of money; track p.id) {
                  <tr>
                    <td><a [routerLink]="['/projects', p.id, 'money']">{{ p.name }}</a></td>
                    <td>{{ p.budget | money: p.currency }}</td>
                    <td class="font-semibold">{{ p.spent | money: p.currency }}</td>
                    <td>
                      @if (p.overBudget) { <span class="badge" data-status="DELAYED">{{ 'money.overBudget' | translate }}</span> }
                      @else {
                        <div class="flex items-center gap-2">
                          <div class="meter min-w-24 flex-1" role="img" [attr.aria-label]="(p.spent | money: p.currency) + ' / ' + (p.budget | money: p.currency)"><span [style.width.%]="share(p)"></span></div>
                          <span class="muted w-10 text-xs" dir="ltr">{{ share(p) | number: '1.0-0' }}%</span>
                        </div>
                      }
                    </td>
                    <td>{{ p.received | money: p.currency }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </mat-card>
      }

      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        @if (s.projects.byStatus.length) {
          <mat-card appearance="outlined" class="p-5">
            <h2 class="section">{{ 'dashboard.byStatus' | translate }}</h2>
            <app-bar-chart [title]="'dashboard.byStatus' | translate" [labels]="statusLabels()" [values]="statusValues()" />
          </mat-card>
        }
        @if (s.projects.progress.length) {
          <mat-card appearance="outlined" class="p-5">
            <h2 class="section">{{ 'dashboard.progress' | translate }}</h2>
            <app-bar-chart [title]="'dashboard.progress' | translate" [labels]="progressLabels()" [values]="progressValues()" [max]="100" suffix="%" />
          </mat-card>
        }
        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'dashboard.deadlines' | translate }}</h2>
          @for (d of s.deadlines; track $index) {
            <div class="row">
              <div class="date-chip"><b>{{ d.date | date: 'd' }}</b><span>{{ d.date | date: 'MMM' }}</span></div>
              <div class="min-w-0 flex-1"><div class="row-title truncate">{{ d.title }}</div><a class="text-sm" [routerLink]="['/projects', d.projectId]">{{ d.project }}</a></div>
              <span class="muted text-sm">{{ d.date }}</span>
            </div>
          } @empty { <app-empty icon="event_available" /> }
        </mat-card>
        @if (s.recent; as recent) {
          <mat-card appearance="outlined" class="p-5">
            <h2 class="section">{{ 'dashboard.recent' | translate }}</h2>
            @for (r of recent; track r.id) {
              <div class="row">
                <app-avatar size="sm" [name]="r.by ?? '—'" />
                <div class="min-w-0 flex-1"><div class="row-title truncate">{{ r.by ?? '—' }}</div><div class="muted mono truncate" dir="ltr">{{ r.action }}</div></div>
                <span class="muted text-xs">{{ r.at | date: 'short' }}</span>
              </div>
            } @empty { <app-empty icon="history" /> }
          </mat-card>
        }
      </div>
    }`,
})
export class DashboardPage {
  private readonly translate = inject(TranslateService);
  private readonly lang = toSignal(this.translate.onLangChange);
  readonly summary = new Fetched<Summary>(() => '/api/v1/dashboard');
  readonly statusLabels = computed(() => {
    this.lang();
    return this.summary.data()?.projects.byStatus.map((s) => this.translate.instant(`projectStatus.${s.status}`) as string) ?? [];
  });
  readonly statusValues = computed(() => this.summary.data()?.projects.byStatus.map((s) => s.count) ?? []);
  readonly progressLabels = computed(() => this.summary.data()?.projects.progress.map((p) => p.name) ?? []);
  readonly progressValues = computed(() => this.summary.data()?.projects.progress.map((p) => p.progress) ?? []);

  /** Part of the budget already used, for the bar only. */
  share(p: { spent: string; budget: string }): number {
    return Number(p.budget) ? Math.min(100, (Number(p.spent) / Number(p.budget)) * 100) : 0;
  }

  constructor() {
    void this.summary.load();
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
