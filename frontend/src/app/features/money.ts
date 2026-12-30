import { NgTemplateOutlet } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { CompanyMoney, EXPENSE_CATEGORIES, Expense, INCOME_CATEGORIES, Invoice, MoneySummary, PAYMENT_METHODS, Payment, ExpenseCategories, ExpenseCategoryTotal } from '../core/operations';
import { NotifyService } from '../core/notify.service';
import { supplierField } from '../shared/supplier-picker';
import { BarChart } from '../shared/bar-chart';
import { Column, DataTable, Fetched, Paged, RowAction, actor, downloader } from '../shared/data';
import { Field, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { PagedList } from '../shared/paged-list';
import { Ring } from '../shared/ring';
import { Charges } from './charges';
import { categoryForm } from './categories';

export const req = [Validators.required];
/** Up to three decimals (millimes). A comma works as the decimal mark. */
export const pattern = Validators.pattern(/^\s*\d{1,15}([.,]\d{1,3})?\s*$/);
export const amount = [Validators.required, pattern];
export const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());
export const decimal = (v: unknown) => String(v).trim().replace(',', '.');
export const normalised = (v: Record<string, unknown>) => ({ ...v, amount: decimal(v['amount']) });
/** Status codes the stylesheet already colours. */
const TONE = { PAID: 'ACTIVE', PARTIAL: 'PENDING', UNPAID: 'DELAYED' } as const;
export const methodField = (): Field => ({ name: 'method', label: 'money.method', type: 'select', value: '',
  options: [{ value: '', labelKey: 'common.none' }, ...PAYMENT_METHODS.map((m) => ({ value: m, labelKey: `money.method_${m}` }))] });

/** The money of one project or, without `projectId`, of the company outside any project. */
@Component({
  selector: 'app-money',
  imports: [...UI, NgTemplateOutlet, RouterLink, MoneyPipe, BarChart, DataTable, Paged, Ring, Charges],
  template: `
    @if (projectId()) {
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
      }
    } @else {
      <app-state [loading]="company.loading() && !company.data()" [error]="company.error()" (retry)="company.load()" />
    }
    @if (projectId()) {
      <ng-container [ngTemplateOutlet]="totals" />
    } @else {
      <!-- One list at a time: stacked, each new line of one pushed the others further down. -->
      <mat-tab-group preserveContent mat-stretch-tabs="false">
        <mat-tab [label]="'moneyTabs.summary' | translate">
          <div class="pt-4">
            <ng-container [ngTemplateOutlet]="totals" />
            @if (company.data(); as c) {
              <div class="mb-3 mt-8"><h2 class="section m-0">{{ 'sources.title' | translate }}</h2></div>
              <mat-card appearance="outlined">
                <div class="table-scroll">
                  <table class="data sources">
                    <thead>
                      <tr><th rowspan="2" scope="col">{{ 'sources.source' | translate }}</th><th colspan="3" scope="colgroup">{{ 'money.in' | translate }}</th><th colspan="2" scope="colgroup">{{ 'money.out' | translate }}</th><th rowspan="2" scope="col">{{ 'sources.balance' | translate }}</th></tr>
                      <tr>@for (h of ['sources.received', 'money.toReceive', 'works.notExecuted', 'sources.paid', 'money.toPay']; track h) { <th scope="col">{{ h | translate }}</th> }</tr>
                    </thead>
                    <tbody>
                      @for (s of sources(); track s.key) {
                        <tr>
                          <td>@if (s.link) { <a [routerLink]="s.link">{{ s.name }}</a> } @else { {{ s.label! | translate }} }</td>
                          @for (v of s.values; track $index) { <td>{{ v === null ? '—' : (v | money: c.currency) }}</td> }
                          <td class="font-semibold" [class.error-text]="s.balance.startsWith('-')">{{ s.balance | money: c.currency }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              </mat-card>
            }
          </div>
        </mat-tab>
        <mat-tab [label]="'moneyTabs.expenses' | translate">
          <div class="pt-4">
            <div class="chips" role="group" [attr.aria-label]="'moneyTabs.expenses' | translate">
              @for (v of expenseViews; track v) {
                <button type="button" [class.on]="view() === v" [attr.aria-pressed]="view() === v" (click)="view.set(v)">{{ 'moneyTabs.' + v | translate }}</button>
              }
            </div>
            <div [hidden]="view() !== 'list'"><ng-container [ngTemplateOutlet]="expenseList" /></div>
            <div [hidden]="view() !== 'charges'"><app-charges (changed)="refresh()" /></div>
          </div>
        </mat-tab>
        @if (can('invoices.view')) {
          <mat-tab [label]="'moneyTabs.invoices' | translate"><div class="pt-4"><ng-container [ngTemplateOutlet]="invoiceList" /></div></mat-tab>
        }
        @if (can('payments.view')) {
          <mat-tab [label]="'moneyTabs.payments' | translate"><div class="pt-4"><ng-container [ngTemplateOutlet]="paymentList" /></div></mat-tab>
        }
      </mat-tab-group>
    }

    @if (projectId() && summary.data(); as m) {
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

    @if (projectId()) {
      <ng-container [ngTemplateOutlet]="expenseList" />
      @if (can('invoices.view')) { <ng-container [ngTemplateOutlet]="invoiceList" /> }
      @if (can('payments.view')) { <ng-container [ngTemplateOutlet]="paymentList" /> }
    }
    <input #file type="file" accept="image/*,.pdf" hidden (change)="upload(file)" />


    <ng-template #totals>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
        @for (t of tiles(); track t.label) {
          <div class="tile" [attr.data-status]="t.tone"><span class="icon-tile"><mat-icon>{{ t.icon }}</mat-icon></span><span class="muted">{{ t.label | translate }}</span>
            <b [class.error-text]="t.value.startsWith('-')">{{ t.value | money: currency() }}</b></div>
        }
      </div>
    </ng-template>
    <ng-template #expenseList>
      <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
        <h2 class="section m-0">{{ (projectId() ? 'money.expenses' : 'money.generalExpenses') | translate }}</h2>
        @if (can('expenses.create')) {
          <button mat-flat-button type="button" [matMenuTriggerFor]="kinds"><mat-icon>add</mat-icon>{{ 'money.addExpense' | translate }}</button>
          <mat-menu #kinds="matMenu">
            <button mat-menu-item type="button" (click)="expense(null, 'MATERIALS')"><mat-icon>local_shipping</mat-icon>{{ 'expenseKind.MATERIALS' | translate }}</button>
            <button mat-menu-item type="button" (click)="expense(null, 'SUBCONTRACTOR')"><mat-icon>handyman</mat-icon>{{ 'expenseKind.SUBCONTRACTOR' | translate }}</button>
            @if (projectId() ? can('attendance.view') : can('employees.manage_salary')) {
              <a mat-menu-item [routerLink]="projectId() ? ['/projects', projectId(), 'attendance'] : ['/payroll']"><mat-icon>engineering</mat-icon>{{ 'expenseKind.EMPLOYEES' | translate }}</a>
            }
            <button mat-menu-item type="button" (click)="expense(null, 'OTHER')"><mat-icon>more_horiz</mat-icon>{{ 'expenseKind.OTHER' | translate }}</button>
          </mat-menu>
        }
      </div>
      <div class="chips mb-3" role="group" [attr.aria-label]="'money.category' | translate">
        @for (k of kindFilters; track k) {
          <button type="button" [class.on]="kind() === k" [attr.aria-pressed]="kind() === k" (click)="showKind(k)">{{ (k ? 'expenseKind.' + k : 'common.all') | translate }}</button>
        }
      </div>
      <app-paged [list]="expenses"><app-table [rows]="expenses.items()" [columns]="expenseColumns" [actions]="expenseActions" /></app-paged>
    </ng-template>
    <ng-template #invoiceList>
      <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
        <h2 class="section m-0">{{ 'money.invoices' | translate }}</h2>
        @if (can('invoices.create')) { <button mat-stroked-button type="button" (click)="invoice(null)"><mat-icon>add</mat-icon>{{ 'money.addInvoice' | translate }}</button> }
      </div>
      <app-paged [list]="invoices"><app-table [rows]="invoices.items()" [columns]="invoiceColumns" [actions]="invoiceActions" /></app-paged>
    </ng-template>
    <ng-template #paymentList>
      <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
        <h2 class="section m-0">{{ 'money.ledger' | translate }}</h2>
        @if (can('payments.create')) { <button mat-stroked-button type="button" (click)="receive()"><mat-icon>add</mat-icon>{{ 'money.addPayment' | translate }}</button> }
      </div>
      <app-paged [list]="payments" [searchable]="false"><app-table [rows]="payments.items()" [columns]="paymentColumns" [actions]="paymentActions" /></app-paged>
    </ng-template>`,
})
export class MoneyView implements OnInit {
  readonly projectId = input<string>();
  readonly kindFilters = ['', 'MATERIALS', 'SUBCONTRACTOR'] as const;
  readonly kind = signal<string>('');
  readonly expenseViews = ['list', 'charges'] as const;
  readonly view = signal<(typeof this.expenseViews)[number]>('list');
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly translate = inject(TranslateService);
  private readonly form = formOpener();
  private readonly supplier = supplierField();
  private readonly notify = inject(NotifyService);
  private readonly act = actor();
  private readonly download = downloader();
  private readonly lang = toSignal(this.translate.onLangChange);
  private readonly uploadTarget = signal('');
  readonly summary = new Fetched<MoneySummary>(() => `${this.url()}/money`);
  readonly company = new Fetched<CompanyMoney>(() => `${this.url()}/summary`);
  readonly expenses = new PagedList<Expense>(() => `${this.url()}/expenses`);
  readonly invoices = new PagedList<Invoice>(() => `${this.url()}/invoices`);
  readonly payments = new PagedList<Payment>(() => `${this.url()}/payments`);

  readonly currency = computed(() => (this.projectId() ? this.summary.data()?.currency : this.company.data()?.currency) ?? 'TND');

  readonly tiles = computed(() => {
    const tile = (label: string, value: string, icon: string, tone: string | null = null) => ({ label: `money.${label}`, value, icon, tone });
    if (!this.projectId()) {
      const c = this.company.data();
      return c ? [
        tile('balance', c.balance, 'account_balance', c.balance.startsWith('-') ? 'DELAYED' : 'ACTIVE'),
        tile('totalReceived', c.received, 'south_west'), tile('paidOut', c.paidOut, 'north_east'),
        tile('toReceive', c.toReceive, 'hourglass_top'), tile('toPay', c.toPay, 'schedule', 'PENDING'), tile('generalTotal', c.general, 'business'),
      ] : [];
    }
    const m = this.summary.data();
    return m ? [
      tile('budget', m.budget, 'account_balance_wallet'), tile('spent', m.spent, 'shopping_cart', 'PENDING'),
      tile('remaining', m.remaining, 'savings', m.remaining.startsWith('-') ? 'DELAYED' : 'ACTIVE'),
      tile('received', m.received, 'south_west', 'ACTIVE'), tile('paidOut', m.paidOut, 'north_east'),
      tile('cash', m.cashBalance, 'payments', m.cashBalance.startsWith('-') ? 'DELAYED' : null),
      tile('toReceive', m.toReceive, 'hourglass_top'), tile('toPay', m.toPay, 'schedule', 'PENDING'),
      ...(m.contractValue !== '0.000' ? [tile('notInvoiced', m.notInvoiced, 'request_quote')] : []),
    ] : [];
  });

  /** One line for each project, then what belongs to none. */
  readonly sources = computed(() => {
    const c = this.company.data();
    if (!c) return [];
    const minus = (a: string, b: string) => (Number(a) - Number(b)).toFixed(3);
    return [
      ...c.projects.map((p) => ({ key: p.id, name: p.name, label: null, link: ['/projects', p.id, 'works'], balance: p.balance,
        values: [p.received, p.toReceive, p.notExecuted, p.paidOut, p.toPay] })),
      { key: 'other', name: '', label: 'sources.other', link: null, balance: minus(c.other.received, c.other.paidOut),
        values: [c.other.received, c.other.toReceive, null, c.other.paidOut, c.other.toPay] },
      ...(Number(c.wageAdvances) ? [{ key: 'wages', name: '', label: 'sources.wages', link: null, balance: minus('0', c.wageAdvances), values: [null, null, null, c.wageAdvances, null] }] : []),
    ];
  });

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
    { label: 'money.payee', value: (e) => [e.payee, e.number].filter(Boolean).join(' · ') || null },
    { label: 'money.category', value: (e) => [e.categoryName ?? this.word(`expenseCategory.${e.category}`), e.service, e.phase].filter(Boolean).join(' · ') },
    { label: 'money.amount', value: (e) => this.show(e.amount) },
    { label: 'money.outstanding', value: (e) => (e.voided ? '' : this.show(e.outstanding)) },
    { label: 'money.status', value: (e) => this.state(e), badge: (e) => (e.voided ? 'CANCELLED' : TONE[e.status]) },
    { label: 'common.note', value: (e) => this.cancelled(e) || e.note },
  ];
  readonly expenseActions: RowAction<Expense>[] = [
    { icon: 'price_check', label: 'money.recordPayment', show: (e) => this.owes(e) && this.can('payments.create'), run: (e) => void this.settle('expenseId', e) },
    { icon: 'event', label: 'money.schedule', show: (e) => this.owes(e) && this.auth.can('payments.create'), run: (e) => void this.schedule('expenseId', e, e.payee) },
    { icon: 'edit', label: 'common.edit', show: (e) => !e.voided && this.can('expenses.update'), run: (e) => void this.expense(e) },
    { icon: 'add_a_photo', label: 'money.addReceipt', show: (e) => !e.voided && this.can('expenses.create'), run: (e) => this.pickFile(`expenses/${e.id}`) },
    { icon: 'download', label: 'common.download', show: (e) => !!e.attachments.length, run: (e) => this.documents(`expenses/${e.id}`, e) },
    { icon: 'block', label: 'money.cancelEntry', show: (e) => !e.voided && this.can('expenses.delete'), run: (e) => void this.cancel(`expenses/${e.id}`) },
  ];
  readonly invoiceColumns: Column<Invoice>[] = [
    { label: 'common.date', value: (i) => i.date },
    { label: 'money.client', value: (i) => [i.party, i.number].filter(Boolean).join(' · ') },
    { label: 'money.amount', value: (i) => this.show(i.amount) },
    { label: 'money.outstanding', value: (i) => (i.voided ? '' : this.show(i.outstanding)) },
    { label: 'money.status', value: (i) => this.state(i), badge: (i) => (i.voided ? 'CANCELLED' : TONE[i.status]) },
    { label: 'common.note', value: (i) => this.cancelled(i) || i.note },
  ];
  readonly invoiceActions: RowAction<Invoice>[] = [
    { icon: 'price_check', label: 'money.recordPayment', show: (i) => this.owes(i) && this.can('payments.create'), run: (i) => void this.settle('invoiceId', i) },
    { icon: 'event', label: 'money.scheduleIn', show: (i) => this.owes(i) && this.auth.can('payments.create'), run: (i) => void this.schedule('invoiceId', i, i.party) },
    { icon: 'edit', label: 'common.edit', show: (i) => !i.voided && this.can('invoices.update'), run: (i) => void this.invoice(i) },
    { icon: 'upload_file', label: 'money.addDocument', show: (i) => !i.voided && this.can('invoices.create'), run: (i) => this.pickFile(`invoices/${i.id}`) },
    { icon: 'download', label: 'common.download', show: (i) => !!i.attachments.length, run: (i) => this.documents(`invoices/${i.id}`, i) },
    { icon: 'block', label: 'money.cancelEntry', show: (i) => !i.voided && this.can('invoices.delete'), run: (i) => void this.cancel(`invoices/${i.id}`) },
  ];
  readonly paymentColumns: Column<Payment>[] = [
    { label: 'common.date', value: (p) => p.date },
    { label: 'money.direction', value: (p) => this.word(p.direction === 'IN' ? 'money.in' : 'money.out') },
    { label: 'money.amount', value: (p) => this.show(p.amount) },
    { label: 'money.party', value: (p) => [p.categoryName, p.party, p.work].filter(Boolean).join(' · ') || null },
    { label: 'money.method', value: (p) => (p.method ? this.word(`money.method_${p.method}`) : null) },
    { label: 'money.reference', value: (p) => p.reference },
    { label: 'common.note', value: (p) => this.cancelled(p) || p.note },
  ];
  readonly paymentActions: RowAction<Payment>[] = [
    { icon: 'upload_file', label: 'money.addDocument', show: (p) => !p.voided && this.can('payments.create'), run: (p) => this.pickFile(`payments/${p.id}`) },
    { icon: 'download', label: 'common.download', show: (p) => !!p.attachments.length, run: (p) => this.documents(`payments/${p.id}`, p) },
    { icon: 'block', label: 'money.cancelEntry', show: (p) => !p.voided && !p.fromDue && this.can('payments.delete'), run: (p) => void this.cancel(`payments/${p.id}`) },
  ];

  ngOnInit(): void {
    this.refresh();
  }

  can(permission: string): boolean {
    return this.auth.can(permission, this.projectId());
  }

  showKind(kind: string): void {
    this.kind.set(kind);
    this.expenses.filter('category', kind);
  }

  /** A new expense starts from who is paid; workers are paid from their hours, not here. */
  async expense(e: Expense | null, kind: string = e?.category ?? 'OTHER'): Promise<void> {
    const listed = kind === 'MATERIALS' || kind === 'SUBCONTRACTOR';
    let who: Field | null = null;
    let own: ExpenseCategoryTotal[] = [];
    try {
      if (listed) who = await this.supplier(kind, e?.supplierId);
      else own = (await firstValueFrom(this.http.get<ExpenseCategories>('/api/v1/expense-categories'))).items
        .filter((c) => c.id === e?.customCategoryId || (!c.archived && c.flow === 'EXPENSE' && c.base === 'OTHER'));
    } catch (error) {
      this.notify.error(error);
      return;
    }
    const phases = this.summary.data()?.phases ?? [];
    const paying: Field[] = e ? [] : [
      { name: 'paidNow', label: 'money.paidNow', type: 'select', value: 'FULL', options: [{ value: 'FULL', labelKey: 'money.paidFull' }, { value: 'NONE', labelKey: 'money.paidNone' }] },
      { name: 'paidPart', label: 'money.paidPart', validators: [pattern] },
      methodField(),
    ];
    const saved = await this.form({
      title: e ? 'common.edit' : `expenseKind.${kind}`,
      fields: [
        ...(who ? [who] : []),
        { name: 'amount', label: 'money.amount', value: e?.amount, validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: e?.date ?? today(), validators: req },
        ...(who ? [] : [this.categoryField(e, kind, own)]),
        ...(this.projectId() ? [{ name: 'phaseId', label: 'tasks.phase', type: 'select' as const, value: e?.phaseId ?? '',
          options: [{ value: '', labelKey: 'common.none' }, ...phases.map((p) => ({ value: p.id, label: p.name }))] }] : []),
        ...paying,
        ...(who ? [] : [{ name: 'payee', label: 'money.payee', value: e?.payee, wide: true }]),
        { name: 'number', label: 'money.invoiceNumber', value: e?.number },
        { name: 'dueDate', label: 'money.dueDate', type: 'date', value: e?.dueDate },
        { name: 'note', label: 'common.note', type: 'textarea', value: e?.note, wide: true },
      ],
      save: (v) => {
        const { paidNow, paidPart, ...rest } = { category: kind, ...normalised(v) } as Record<string, unknown>;
        const part = paidPart ? decimal(paidPart) : '';
        // One of the company's own categories travels as `own:<id>`.
        const chosen = String(rest['category']);
        rest['customCategoryId'] = chosen.startsWith('own:') ? chosen.slice(4) : null;
        if (chosen.startsWith('own:')) rest['category'] = 'OTHER';
        // A provider chosen on the quick entry page stays while the payee is not rewritten.
        if (!who && e?.supplierId && rest['payee'] === e.payee) rest['supplierId'] = e.supplierId;
        const paidAmount = part || (paidNow === 'FULL' ? (rest['amount'] as string) : undefined);
        // The service comes from the list, unless this expense had its own.
        const service = e?.service && rest['supplierId'] === e.supplierId ? e.service : undefined;
        const body = e ? { ...rest, service } : { ...rest, paidAmount };
        return firstValueFrom(e ? this.http.patch(`${this.url()}/expenses/${e.id}`, body) : this.http.post(`${this.url()}/expenses`, body));
      },
    });
    if (saved) this.refresh();
  }

  private categoryField(e: Expense | null, kind: string, own: ExpenseCategoryTotal[]): Field {
    const builtIn = EXPENSE_CATEGORIES.filter((c) => c === e?.category || !['MATERIALS', 'SUBCONTRACTOR', 'LABOUR'].includes(c));
    return {
      name: 'category', label: 'money.category', type: 'select', validators: req,
      value: e?.customCategoryId ? `own:${e.customCategoryId}` : kind,
      options: [...own.map((c) => ({ value: `own:${c.id}`, label: c.name })), ...builtIn.map((c) => ({ value: c, labelKey: `expenseCategory.${c}` }))],
      add: {
        label: 'categories.add',
        run: async () => {
          let added: { value: string; label: string } | null = null;
          await this.form(categoryForm(this.http, null, 'EXPENSE', (c) => (added = { value: `own:${c.id}`, label: c.name })));
          return added;
        },
      },
    };
  }

  async invoice(i: Invoice | null): Promise<void> {
    const saved = await this.form({
      title: i ? 'money.editInvoice' : 'money.addInvoice',
      fields: [
        { name: 'party', label: 'money.client', value: i?.party, validators: req, wide: true },
        { name: 'amount', label: 'money.amount', value: i?.amount, validators: amount },
        { name: 'number', label: 'money.invoiceNumber', value: i?.number },
        { name: 'date', label: 'money.invoiceDate', type: 'date', value: i?.date ?? today(), validators: req },
        { name: 'dueDate', label: 'money.dueDate', type: 'date', value: i?.dueDate },
        { name: 'note', label: 'common.note', type: 'textarea', value: i?.note, wide: true },
      ],
      save: (v) => firstValueFrom(i ? this.http.patch(`${this.url()}/invoices/${i.id}`, normalised(v)) : this.http.post(`${this.url()}/invoices`, normalised(v))),
    });
    if (saved) this.refresh();
  }

  /** Money received that settles no invoice: an advance, other income, financing. */
  async receive(): Promise<void> {
    await this.pay('money.addPayment', '', [
      { name: 'category', label: 'money.incomeCategory', type: 'select', value: this.projectId() ? 'CLIENT' : 'OTHER_REVENUE', validators: req,
        options: INCOME_CATEGORIES.map((c) => ({ value: c, labelKey: `money.income_${c}` })) },
      { name: 'party', label: 'money.party' },
    ], {});
  }

  async settle(link: 'expenseId' | 'invoiceId', row: Expense | Invoice): Promise<void> {
    await this.pay('money.recordPayment', row.outstanding, [], { [link]: row.id });
  }

  private async pay(title: string, value: string, extra: Field[], link: Record<string, string>): Promise<void> {
    const saved = await this.form({
      title,
      fields: [
        { name: 'amount', label: 'money.amount', value, validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        ...extra,
        methodField(),
        { name: 'dueDate', label: 'quick.traiteDue', type: 'date', showIf: (v) => v['method'] === 'TRAITE' },
        { name: 'reference', label: 'money.reference' },
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/payments`, { ...normalised(v), ...link })),
    });
    if (saved) this.refresh();
  }

  async schedule(link: 'expenseId' | 'invoiceId', row: Expense | Invoice, party: string | null): Promise<void> {
    const out = link === 'expenseId';
    const saved = await this.form({
      title: out ? 'money.schedule' : 'money.scheduleIn',
      fields: [
        { name: 'kind', label: 'money.chequeKind', type: 'select', value: 'CHEQUE', validators: req, options: ['CHEQUE', 'TRAITE'].map((v) => ({ value: v, labelKey: `treasury.kind_${v}` })) },
        { name: 'number', label: 'money.chequeNumber' },
        { name: 'amount', label: 'money.amount', value: row.outstanding, validators: amount },
        { name: 'dueDate', label: 'money.dueDate', type: 'date', value: row.dueDate ?? today(), validators: req },
        { name: 'party', label: 'money.party', value: party, validators: req, wide: true },
      ],
      save: (v) => firstValueFrom(this.http.post('/api/v1/treasury/dues', { ...normalised(v), direction: out ? 'PAY' : 'RECEIVE', [link]: row.id })),
    });
    if (saved) this.refresh();
  }

  async upload(element: HTMLInputElement): Promise<void> {
    const file = element.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    element.value = '';
    await this.act(() => firstValueFrom(this.http.post(`${this.url()}/${this.uploadTarget()}/attachments`, body)), () => this.refresh());
  }

  private pickFile(path: string): void {
    this.uploadTarget.set(path);
    document.querySelector<HTMLInputElement>('app-money input[type=file]')?.click();
  }

  private documents(path: string, row: { attachments: { id: string; name: string }[] }): void {
    for (const f of row.attachments) void this.download(`${this.url()}/${path}/attachments/${f.id}`, f.name);
  }

  private async cancel(path: string): Promise<void> {
    const saved = await this.form({
      title: 'money.cancelEntry',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: [...req, Validators.minLength(2)], wide: true }],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/${path}/cancel`, v)),
    });
    if (saved) this.refresh();
  }

  refresh(): void {
    if (this.projectId()) void this.summary.load();
    else if (this.can('payments.view')) void this.company.load();
    this.expenses.reload();
    if (this.can('invoices.view')) this.invoices.reload();
    if (this.can('payments.view')) this.payments.reload();
  }

  private state(row: Expense | Invoice): string {
    if (row.voided) return this.word('money.cancelled');
    const due = row.status !== 'PAID' && row.dueDate ? ` · ${row.dueDate}` : '';
    return this.word(`money.status_${row.status}`) + due;
  }

  private owes(row: { voided: boolean; status: string }): boolean {
    return !row.voided && row.status !== 'PAID';
  }

  private show(value: string): string {
    return this.formatted.transform(value, this.currency());
  }

  private word(key: string): string {
    return this.translate.instant(key) as string;
  }

  private url(): string {
    const id = this.projectId();
    return id ? `/api/v1/projects/${id}` : '/api/v1/finance';
  }
}

@Component({
  imports: [...UI, MoneyView],
  template: `
    <app-page-header [heading]="'money.company' | translate" [subtitle]="'money.companySubtitle' | translate" />
    <app-money />`,
})
export class FinancePage {}
