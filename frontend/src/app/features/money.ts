import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { EXPENSE_CATEGORIES, Expense, MoneySummary, Payment } from '../core/operations';
import { BarChart } from '../shared/bar-chart';
import { Column, DataTable, Fetched, Paged, RowAction, actor, downloader } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { PagedList } from '../shared/paged-list';
import { Ring } from '../shared/ring';

const req = [Validators.required];
/** Up to three decimals (millimes). A comma works as the decimal mark. */
const amount = [Validators.required, Validators.pattern(/^\s*\d{1,15}([.,]\d{1,3})?\s*$/)];
const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());
const normalised = (v: Record<string, unknown>) => ({ ...v, amount: String(v['amount']).trim().replace(',', '.') });

@Component({
  selector: 'app-money',
  imports: [...UI, RouterLink, MoneyPipe, BarChart, DataTable, Paged, Ring],
  template: `
    <app-state [loading]="summary.loading() && !summary.data()" [error]="summary.error()" (retry)="summary.load()" />
    @if (summary.data(); as m) {
      @if (used(); as u) {
        <mat-card appearance="outlined" class="burn mb-4">
          <app-ring [value]="u.percent" [label]="'money.used' | translate" />
          <div class="min-w-0">
            <div class="burn-label">{{ 'money.spent' | translate }}</div>
            <div class="burn-figure">{{ m.spent | money: m.currency }}</div>
            <div class="burn-of">{{ 'money.budget' | translate }} · {{ m.budget | money: m.currency }}</div>
          </div>
        </mat-card>
      }
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
        <div class="tile"><span class="icon-tile"><mat-icon>account_balance_wallet</mat-icon></span><span class="muted">{{ 'money.budget' | translate }}</span><b>{{ m.budget | money: m.currency }}</b></div>
        <div class="tile" data-status="PENDING"><span class="icon-tile"><mat-icon>shopping_cart</mat-icon></span><span class="muted">{{ 'money.spent' | translate }}</span><b>{{ m.spent | money: m.currency }}</b></div>
        <div class="tile" [attr.data-status]="m.remaining.startsWith('-') ? 'DELAYED' : 'ACTIVE'"><span class="icon-tile"><mat-icon>savings</mat-icon></span><span class="muted">{{ 'money.remaining' | translate }}</span>
          <b [class.error-text]="m.remaining.startsWith('-')">{{ m.remaining | money: m.currency }}</b></div>
        <div class="tile" data-status="ACTIVE"><span class="icon-tile"><mat-icon>south_west</mat-icon></span><span class="muted">{{ 'money.received' | translate }}</span><b>{{ m.received | money: m.currency }}</b></div>
        @if (m.contractValue !== '0.000') {
          <div class="tile"><span class="icon-tile"><mat-icon>request_quote</mat-icon></span><span class="muted">{{ 'money.clientOwes' | translate }}</span><b>{{ m.clientOwes | money: m.currency }}</b></div>
        }
        <div class="tile" [attr.data-status]="m.cashBalance.startsWith('-') ? 'DELAYED' : null"><span class="icon-tile"><mat-icon>payments</mat-icon></span><span class="muted">{{ 'money.cash' | translate }}</span>
          <b [class.error-text]="m.cashBalance.startsWith('-')">{{ m.cashBalance | money: m.currency }}</b></div>
      </div>

      @if (m.unpriced.days) {
        <p class="notice mt-4" role="alert">
          <mat-icon aria-hidden="true">warning</mat-icon>
          <span>{{ 'money.unpriced' | translate: { days: m.unpriced.days, names: m.unpriced.employees.join(', ') } }}</span>
          <a class="font-semibold underline" routerLink="/workforce">{{ 'nav.workforce' | translate }}</a>
        </p>
      }

      @if (m.byCategory.length) {
        <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          @for (chart of charts(); track chart.title) {
            <mat-card appearance="outlined" class="p-5">
              <h2 class="section">{{ chart.title | translate }}</h2>
              <app-bar-chart [title]="chart.title | translate" [labels]="chart.labels" [values]="chart.values" [suffix]="' ' + m.currency" />
            </mat-card>
          }
        </div>
      }
    }

    <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
      <h2 class="section m-0">{{ 'money.expenses' | translate }}</h2>
      @if (can('expenses.create')) { <button mat-flat-button type="button" (click)="expense(null)"><mat-icon>add</mat-icon>{{ 'money.addExpense' | translate }}</button> }
    </div>
    <app-paged [list]="expenses"><app-table [rows]="expenses.items()" [columns]="expenseColumns" [actions]="expenseActions" /></app-paged>
    <input #file type="file" accept="image/*,.pdf" hidden (change)="upload(file)" />

    @if (can('payments.view')) {
      <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
        <h2 class="section m-0">{{ 'money.payments' | translate }}</h2>
        @if (can('payments.create')) { <button mat-stroked-button type="button" (click)="payment()"><mat-icon>add</mat-icon>{{ 'money.addPayment' | translate }}</button> }
      </div>
      <app-paged [list]="payments" [searchable]="false"><app-table [rows]="payments.items()" [columns]="paymentColumns" [actions]="paymentActions" /></app-paged>
    }`,
})
export class MoneyView implements OnInit {
  readonly projectId = input.required<string>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly translate = inject(TranslateService);
  private readonly form = formOpener();
  private readonly act = actor();
  private readonly download = downloader();
  private readonly lang = toSignal(this.translate.onLangChange);
  private readonly uploadTarget = signal('');
  readonly summary = new Fetched<MoneySummary>(() => `${this.url()}/money`);
  readonly expenses = new PagedList<Expense>(() => `${this.url()}/expenses`);
  readonly payments = new PagedList<Payment>(() => `${this.url()}/payments`);

  /** Numbers are for bar lengths only; every figure that is read comes from the server's decimals. */
  readonly charts = computed(() => {
    this.lang();
    const m = this.summary.data();
    if (!m) return [];
    const chart = (title: string, rows: { label: string; total: string }[]) => ({ title, labels: rows.map((r) => r.label), values: rows.map((r) => Number(r.total)) });
    return [
      chart('money.byCategory', m.byCategory.map((r) => ({ label: this.word(`expenseCategory.${r.category}`), total: r.total }))),
      chart('money.byMonth', m.byMonth.map((r) => ({ label: r.month, total: r.total }))),
      ...(m.phases.length ? [chart('money.byPhase', m.byPhase.map((r) => ({ label: r.phase ?? this.word('plan.noPhase'), total: r.total })))] : []),
    ];
  });

  readonly used = computed(() => {
    const m = this.summary.data();
    return m && Number(m.budget) ? { percent: (Number(m.spent) / Number(m.budget)) * 100 } : null;
  });

  private readonly cancelled = (row: { voided: boolean; voidReason: string | null }) =>
    row.voided ? `${this.word('money.cancelled')}: ${row.voidReason}` : '';
  private readonly formatted = new MoneyPipe(); // field initialiser, so injection works

  readonly expenseColumns: Column<Expense>[] = [
    { label: 'common.date', value: (e) => e.date },
    { label: 'money.amount', value: (e) => this.show(e.amount) },
    { label: 'money.category', value: (e) => this.word(`expenseCategory.${e.category}`) },
    { label: 'money.payee', value: (e) => e.payee },
    { label: 'tasks.phase', value: (e) => e.phase },
    { label: 'common.note', value: (e) => this.cancelled(e) || e.note },
    { label: 'money.receipts', value: (e) => e.attachments.length || '' },
  ];
  readonly expenseActions: RowAction<Expense>[] = [
    { icon: 'edit', label: 'common.edit', show: (e) => !e.voided && this.can('expenses.update'), run: (e) => void this.expense(e) },
    { icon: 'add_a_photo', label: 'money.addReceipt', show: (e) => !e.voided && this.can('expenses.create'), run: (e) => this.pickFile(e.id) },
    { icon: 'download', label: 'common.download', show: (e) => !!e.attachments.length, run: (e) => this.receipts(e) },
    { icon: 'block', label: 'money.cancelEntry', show: (e) => !e.voided && this.can('expenses.delete'), run: (e) => void this.cancel(`expenses/${e.id}`) },
  ];
  readonly paymentColumns: Column<Payment>[] = [
    { label: 'common.date', value: (p) => p.date },
    { label: 'money.amount', value: (p) => this.show(p.amount) },
    { label: 'common.note', value: (p) => this.cancelled(p) || p.note },
  ];
  readonly paymentActions: RowAction<Payment>[] = [
    { icon: 'block', label: 'money.cancelEntry', show: (p) => !p.voided && this.can('payments.delete'), run: (p) => void this.cancel(`payments/${p.id}`) },
  ];

  ngOnInit(): void {
    void this.summary.load();
    this.expenses.reload();
    if (this.can('payments.view')) this.payments.reload();
  }

  can(permission: string): boolean {
    return this.auth.can(permission, this.projectId());
  }

  async expense(e: Expense | null): Promise<void> {
    const phases = this.summary.data()?.phases ?? [];
    const saved = await this.form({
      title: e ? 'common.edit' : 'money.addExpense',
      fields: [
        { name: 'amount', label: 'money.amount', value: e?.amount, validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: e?.date ?? today(), validators: req },
        { name: 'category', label: 'money.category', type: 'select', value: e?.category ?? 'MATERIALS', validators: req,
          options: EXPENSE_CATEGORIES.map((c) => ({ value: c, labelKey: `expenseCategory.${c}` })) },
        { name: 'phaseId', label: 'tasks.phase', type: 'select', value: e?.phaseId ?? '',
          options: [{ value: '', labelKey: 'common.none' }, ...phases.map((p) => ({ value: p.id, label: p.name }))] },
        { name: 'payee', label: 'money.payee', value: e?.payee, wide: true },
        { name: 'note', label: 'common.note', type: 'textarea', value: e?.note, wide: true },
      ],
      save: (v) => firstValueFrom(e ? this.http.patch(`${this.url()}/expenses/${e.id}`, normalised(v)) : this.http.post(`${this.url()}/expenses`, normalised(v))),
    });
    if (saved) this.refresh();
  }

  async payment(): Promise<void> {
    const saved = await this.form({
      title: 'money.addPayment',
      fields: [
        { name: 'amount', label: 'money.amount', validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/payments`, normalised(v))),
    });
    if (saved) this.refresh();
  }

  async upload(element: HTMLInputElement): Promise<void> {
    const file = element.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    element.value = '';
    await this.act(() => firstValueFrom(this.http.post(`${this.url()}/expenses/${this.uploadTarget()}/attachments`, body)), () => this.expenses.reload());
  }

  private pickFile(expenseId: string): void {
    this.uploadTarget.set(expenseId);
    document.querySelector<HTMLInputElement>('app-money input[type=file]')?.click();
  }

  private receipts(e: Expense): void {
    for (const f of e.attachments) void this.download(`${this.url()}/expenses/${e.id}/attachments/${f.id}`, f.name);
  }

  private async cancel(path: string): Promise<void> {
    const saved = await this.form({
      title: 'money.cancelEntry',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: [...req, Validators.minLength(2)], wide: true }],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/${path}/cancel`, v)),
    });
    if (saved) this.refresh();
  }

  private refresh(): void {
    void this.summary.load();
    this.expenses.reload();
    if (this.can('payments.view')) this.payments.reload();
  }

  private show(value: string): string {
    return this.formatted.transform(value, this.summary.data()?.currency ?? 'TND');
  }

  private word(key: string): string {
    return this.translate.instant(key) as string;
  }

  private url(): string {
    return `/api/v1/projects/${this.projectId()}`;
  }
}
