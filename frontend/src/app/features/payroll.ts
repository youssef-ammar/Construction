import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { LanguageService } from '../core/language.service';
import { PayAccount, PayDetail, PayOverview } from '../core/operations';
import { Fetched } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { confirmer } from '../shared/ui';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';

const req = [Validators.required];
const amount = [Validators.required, Validators.pattern(/^\s*\d{1,15}([.,]\d{1,3})?\s*$/)];
const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());
const decimal = (v: unknown) => String(v).trim().replace(',', '.');
const WEEK = [1, 2, 3, 4, 5, 6, 7];

/** Dates and weekday names in the reader's language. */
export function dates() {
  const language = inject(LanguageService);
  return {
    day: (iso: string) => new Intl.DateTimeFormat(language.current(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`)),
    month: (ym: string) => new Intl.DateTimeFormat(language.current(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`)),
    weekday: (n: number) => new Intl.DateTimeFormat(language.current(), { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, n)),
  };
}

/** The three things a contractor does about a worker's money. */
function wageActions() {
  const http = inject(HttpClient);
  const form = formOpener();
  const translate = inject(TranslateService);
  const format = dates();
  const url = (id: string) => `/api/v1/payroll/${id}`;
  return {
    pay: (w: PayAccount) =>
      form({
        title: 'payroll.pay',
        fields: [
          // Prefilled with what is due, so paying is usually just "Save".
          { name: 'amount', label: 'money.amount', value: Number(w.dueNow) > 0 ? w.dueNow : Number(w.owed) > 0 ? w.owed : '', validators: amount },
          { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
          { name: 'note', label: 'common.note', wide: true },
        ],
        save: (v) => firstValueFrom(http.post(`${url(w.id)}/payments`, { ...v, amount: decimal(v['amount']) })),
      }),
    rate: (w: PayDetail, projectId = '') =>
      form({
        title: 'payroll.changeRate',
        fields: [
          {
            name: 'projectId', label: 'common.project', type: 'select', value: projectId, wide: true,
            options: [{ value: '', labelKey: 'payroll.usualRate' }, ...w.projects.map((p) => ({ value: p.id, label: p.name }))],
          },
          { name: 'hourlyRate', label: 'payroll.newRate', value: '', validators: amount },
          { name: 'effectiveFrom', label: 'payroll.fromDate', type: 'date', value: today(), validators: req },
        ],
        save: (v) =>
          firstValueFrom(http.post(`${url(w.id)}/rates`, { hourlyRate: decimal(v['hourlyRate']), effectiveFrom: v['effectiveFrom'], projectId: v['projectId'] || undefined })),
      }),
    schedule: (w: PayAccount) =>
      form({
        title: 'payroll.schedule',
        fields: [
          {
            name: 'when', label: 'payroll.when', type: 'select', wide: true, validators: req,
            value: w.frequency === 'DAILY' ? 'DAILY:1' : `${w.frequency}:${w.payDay}`,
            options: [
              { value: 'DAILY:1', labelKey: 'payroll.everyDay' },
              ...WEEK.map((n) => ({ value: `WEEKLY:${n}`, label: `${translate.instant('payroll.everyWeek') as string}: ${format.weekday(n)}` })),
              ...Array.from({ length: 28 }, (_, i) => ({ value: `MONTHLY:${i + 1}`, label: translate.instant('payroll.everyMonth', { day: i + 1 }) as string })),
            ],
          },
        ],
        save: (v) => {
          const [frequency, payDay] = String(v['when']).split(':');
          return firstValueFrom(http.put(`${url(w.id)}/schedule`, { frequency, payDay: Number(payDay) }));
        },
      }),
  };
}

type Filter = 'ALL' | 'DUE' | 'DAILY' | 'WEEKLY' | 'MONTHLY';

@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-page-header [heading]="'nav.payroll' | translate" [subtitle]="'payroll.subtitle' | translate" />
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    @if (data.data(); as p) {
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div class="tile hot" [attr.data-status]="+p.totals.dueNow ? 'PENDING' : 'ACTIVE'"><span class="icon-tile"><mat-icon>notifications_active</mat-icon></span>
          <span class="muted">{{ 'payroll.dueNow' | translate }}</span><b>{{ p.totals.dueNow | money: p.currency }}</b><small>{{ 'payroll.dueHint' | translate }}</small></div>
        <div class="tile"><span class="icon-tile"><mat-icon>hourglass_top</mat-icon></span>
          <span class="muted">{{ 'payroll.owedAll' | translate }}</span><b>{{ p.totals.owed | money: p.currency }}</b><small>{{ 'payroll.owedHint' | translate }}</small></div>
        <div class="tile" data-status="ACTIVE"><span class="icon-tile"><mat-icon>check_circle</mat-icon></span>
          <span class="muted">{{ 'payroll.paidMonth' | translate }}</span><b>{{ p.totals.paidThisMonth | money: p.currency }}</b><small>{{ 'payroll.earnedMonth' | translate }}: {{ p.totals.earnedThisMonth | money: p.currency }}</small></div>
      </div>

      <div class="filters mt-6">
        <mat-form-field class="grow"><mat-icon matPrefix aria-hidden="true">search</mat-icon><mat-label>{{ 'payroll.find' | translate }}</mat-label>
          <input matInput #q (input)="search.set(q.value)" /></mat-form-field>
        <div class="chips" role="group">
          @for (f of filters; track f) {
            <button type="button" [class.on]="filter() === f" [attr.aria-pressed]="filter() === f" (click)="filter.set(f)">{{ 'payroll.filter_' + f | translate }}</button>
          }
        </div>
      </div>

      <div class="flex flex-col gap-3">
        @for (w of shown(); track w.id) {
          <mat-card appearance="outlined" class="worker">
            <div class="who person">
              <app-avatar [name]="w.name" />
              <div class="min-w-0">
                <a class="row-title" [routerLink]="['/payroll', w.id]">{{ w.name }}</a>
                <div class="muted text-xs">{{ w.position }}</div>
                <div class="text-xs font-semibold">
                  @if (+w.dailyRate) { {{ w.hourlyRate | money: p.currency }} {{ 'payroll.perHour' | translate }} }
                  @else if (!w.projectRates) { <span class="error-text">{{ 'payroll.noRate' | translate }}</span> }
                </div>
                @if (w.projectRates) { <div class="muted text-xs">{{ 'payroll.ownRates' | translate: { n: w.projectRates } }}</div> }
              </div>
            </div>
            <div class="fig"><small>{{ 'payroll.hours' | translate }}</small><b>{{ w.hoursThisMonth }} h</b><span>{{ 'payroll.daysWorked' | translate: { n: w.daysThisMonth } }}</span></div>
            <div class="fig"><small>{{ 'payroll.earned' | translate }}</small><b>{{ w.earned | money: p.currency }}</b></div>
            <div class="fig"><small>{{ 'payroll.paid' | translate }}</small><b>{{ w.paid | money: p.currency }}</b></div>
            <div class="fig owed" [class.due]="+w.dueNow > 0"><small>{{ (+w.owed < 0 ? 'payroll.advance' : 'payroll.owed') | translate }}</small><b>{{ abs(w.owed) | money: p.currency }}</b>
              @if (w.state === 'DUE') { <span class="badge" data-status="PENDING">{{ 'payroll.payNowAmount' | translate }}: {{ w.dueNow | money: p.currency }}</span> }
              @else if (w.state === 'UPCOMING') { <span>{{ 'payroll.payOn' | translate }} {{ format.day(w.nextPayday) }}</span> }
              @else if (w.state === 'SETTLED') { <span class="badge" data-status="ACTIVE">{{ 'payroll.settled' | translate }}</span> }
            </div>
            <div class="act">
              <span class="muted text-xs">{{ when(w) }}</span>
              <div class="flex gap-2">
                <a mat-stroked-button [routerLink]="['/payroll', w.id]">{{ 'payroll.details' | translate }}</a>
                <button mat-flat-button type="button" (click)="pay(w)"><mat-icon>payments</mat-icon>{{ 'payroll.payButton' | translate }}</button>
              </div>
            </div>
          </mat-card>
        } @empty { <mat-card appearance="outlined"><app-empty icon="groups" /></mat-card> }
      </div>
    }`,
})
export class PayrollPage {
  private readonly translate = inject(TranslateService);
  private readonly lang = toSignal(this.translate.onLangChange);
  private readonly actions = wageActions();
  readonly format = dates();
  readonly data = new Fetched<PayOverview>(() => '/api/v1/payroll');
  readonly filters: Filter[] = ['ALL', 'DUE', 'DAILY', 'WEEKLY', 'MONTHLY'];
  readonly filter = signal<Filter>('ALL');
  readonly search = signal('');
  /** Those waiting for money come first. */
  readonly shown = computed(() => {
    const q = this.search().trim().toLocaleLowerCase();
    const f = this.filter();
    return (this.data.data()?.workers ?? [])
      .filter((w) => (f === 'ALL' || (f === 'DUE' ? w.state === 'DUE' : w.frequency === f)) && w.name.toLocaleLowerCase().includes(q))
      .sort((a, b) => Number(b.dueNow) - Number(a.dueNow) || Number(b.owed) - Number(a.owed));
  });

  constructor() {
    void this.data.load();
  }

  abs = (v: string) => v.replace('-', '');

  when(w: PayAccount): string {
    this.lang();
    if (w.frequency === 'DAILY') return this.translate.instant('payroll.everyDay') as string;
    if (w.frequency === 'WEEKLY') return `${this.translate.instant('payroll.everyWeek') as string}: ${this.format.weekday(w.payDay)}`;
    return this.translate.instant('payroll.everyMonth', { day: w.payDay }) as string;
  }

  async pay(w: PayAccount): Promise<void> {
    if (await this.actions.pay(w)) await this.data.load();
  }
}

@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    @if (data.data(); as w) {
      <app-page-header [heading]="w.name" [eyebrow]="w.reference + (w.position ? ' · ' + w.position : '')">
        <a mat-button routerLink="/payroll"><mat-icon class="flip">arrow_back</mat-icon>{{ 'nav.payroll' | translate }}</a>
        <button mat-stroked-button type="button" (click)="schedule(w)"><mat-icon>event_repeat</mat-icon>{{ 'payroll.schedule' | translate }}</button>
        <button mat-stroked-button type="button" (click)="rate(w)"><mat-icon>trending_up</mat-icon>{{ 'payroll.changeRate' | translate }}</button>
        <button mat-flat-button type="button" (click)="pay(w)"><mat-icon>payments</mat-icon>{{ 'payroll.payButton' | translate }}</button>
      </app-page-header>

      <mat-card appearance="outlined" class="sum-line">
        <div><small>{{ 'payroll.earned' | translate }}</small><b>{{ w.earned | money: w.currency }}</b><span>{{ w.hoursTotal }} h · {{ 'payroll.daysWorked' | translate: { n: w.daysTotal } }}</span></div>
        <i aria-hidden="true">−</i>
        <div><small>{{ 'payroll.paid' | translate }}</small><b>{{ w.paid | money: w.currency }}</b>
          <span>@if (w.lastPaid; as l) { {{ 'payroll.lastPaid' | translate }} {{ format.day(l.date) }} }</span></div>
        <i aria-hidden="true">=</i>
        <div class="result" [class.due]="+w.dueNow > 0"><small>{{ (+w.owed < 0 ? 'payroll.advance' : 'payroll.owed') | translate }}</small><b>{{ abs(w.owed) | money: w.currency }}</b>
          <span>@if (+w.dueNow > 0) { {{ 'payroll.payNowAmount' | translate }}: {{ w.dueNow | money: w.currency }} } @else if (+w.owed > 0) { {{ 'payroll.payOn' | translate }} {{ format.day(w.nextPayday) }} }</span></div>
      </mat-card>

      @if (w.unpricedDays) {
        <p class="notice mt-4" role="alert"><mat-icon aria-hidden="true">warning</mat-icon>{{ 'payroll.unpriced' | translate: { n: w.unpricedDays } }}</p>
      }

      <mat-card appearance="outlined" class="mt-4 p-5">
        <h2 class="section">{{ 'payroll.byProject' | translate }}</h2>
        @for (p of w.projects; track p.id) {
          <div class="row flex-wrap">
            <div class="min-w-40 flex-1"><div class="row-title">{{ p.name }}</div>
              <div class="muted text-xs">{{ p.hours }} h · {{ 'payroll.daysWorked' | translate: { n: p.days } }} · {{ p.earned | money: w.currency }}</div></div>
            <div class="text-end"><b>@if (+p.dailyRate) { {{ p.hourlyRate | money: w.currency }} {{ 'payroll.perHour' | translate }} } @else { {{ 'payroll.noRate' | translate }} }</b>
              <div class="muted text-xs">{{ (p.ownRate ? 'payroll.ownRate' : 'payroll.usualRate') | translate }}</div></div>
            <button mat-stroked-button type="button" (click)="rate(w, p.id)">{{ 'payroll.setRate' | translate }}</button>
            @if (p.ownRate) { <button mat-icon-button type="button" (click)="useUsual(p.id)" [attr.aria-label]="'payroll.useUsual' | translate" [matTooltip]="'payroll.useUsual' | translate"><mat-icon>undo</mat-icon></button> }
          </div>
        } @empty { <app-empty icon="apartment" /> }
      </mat-card>

      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'payroll.byRate' | translate }}</h2>
          @for (r of w.byRate; track $index) {
            <div class="row">
              <div><div class="row-title">{{ r.project }} · @if (r.hourlyRate) { {{ r.hourlyRate | money: w.currency }} {{ 'payroll.perHour' | translate }} } @else { {{ 'payroll.noRate' | translate }} }</div>
                <div class="muted text-xs">{{ format.day(r.from) }} → {{ format.day(r.to) }} · {{ r.hours }} h · {{ 'payroll.daysWorked' | translate: { n: r.days } }}@if (r.overtime) { · {{ 'attendance.overtime' | translate }} {{ r.overtime }} h }</div></div>
              <b>{{ r.earned | money: w.currency }}</b>
            </div>
          } @empty { <app-empty icon="event_busy" /> }
        </mat-card>

        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'payroll.byMonth' | translate }}</h2>
          @for (m of w.byMonth; track m.month) {
            <div class="row"><div><div class="row-title">{{ format.month(m.month) }}</div><div class="muted text-xs">{{ m.hours }} h · {{ 'payroll.daysWorked' | translate: { n: m.days } }}</div></div><b>{{ m.earned | money: w.currency }}</b></div>
          } @empty { <app-empty icon="calendar_month" /> }
        </mat-card>

        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'payroll.payments' | translate }}</h2>
          @for (x of w.payments; track x.id) {
            <div class="row">
              <div class="flex-1"><div class="row-title" [class.struck]="x.voided">{{ x.amount | money: w.currency }}</div>
                <div class="muted text-xs">{{ format.day(x.date) }}@if (x.note) { · {{ x.note }} }@if (x.voided) { · {{ 'money.cancelled' | translate }}: {{ x.voidReason }} }</div></div>
              @if (!x.voided) { @if (auth.mayUndo()) { <button mat-icon-button type="button" (click)="cancel(x.id)" [attr.aria-label]="'money.cancelEntry' | translate" [matTooltip]="'money.cancelEntry' | translate"><mat-icon>block</mat-icon></button> } }
            </div>
          } @empty { <app-empty icon="payments" /> }
        </mat-card>

        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'payroll.recentDays' | translate }}</h2>
          <div class="max-h-96 overflow-auto">
            @for (d of w.days; track $index) {
              <div class="row text-sm"><span class="w-28">{{ format.day(d.date) }}</span><span class="muted min-w-0 flex-1 truncate">{{ d.project }}</span>
                <span class="muted" dir="ltr">{{ d.hours }} h</span><b class="w-24 text-end">@if (d.amount !== null) { {{ d.amount | money: w.currency }} } @else { — }</b></div>
            } @empty { <app-empty icon="event_busy" /> }
          </div>
        </mat-card>
      </div>
    }`,
})
export class PayrollWorkerPage implements OnInit {
  readonly employeeId = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly actions = wageActions();
  private readonly confirm = confirmer();
  readonly format = dates();
  readonly data = new Fetched<PayDetail>(() => `/api/v1/payroll/${this.employeeId()}`);

  ngOnInit(): void {
    void this.data.load();
  }

  abs = (v: string) => v.replace('-', '');

  async pay(w: PayAccount): Promise<void> {
    if (await this.actions.pay(w)) await this.data.load();
  }

  async rate(w: PayDetail, projectId = ''): Promise<void> {
    if (await this.actions.rate(w, projectId)) await this.data.load();
  }

  async useUsual(projectId: string): Promise<void> {
    const ok = await this.confirm('payroll.useUsualConfirm');
    if (!ok) return;
    await firstValueFrom(this.http.delete(`/api/v1/payroll/${this.employeeId()}/rates/${projectId}`));
    await this.data.load();
  }

  async schedule(w: PayAccount): Promise<void> {
    if (await this.actions.schedule(w)) await this.data.load();
  }

  async cancel(paymentId: string): Promise<void> {
    const saved = await this.form({
      title: 'money.cancelEntry',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: [...req, Validators.minLength(2)], wide: true }],
      save: (v) => firstValueFrom(this.http.post(`/api/v1/payroll/${this.employeeId()}/payments/${paymentId}/cancel`, v)),
    });
    if (saved) await this.data.load();
  }
}
