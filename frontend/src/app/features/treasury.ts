import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Due, Treasury } from '../core/operations';
import { Fetched } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { dates } from './payroll';

const req = [Validators.required];
const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());
const decimal = (v: unknown) => String(v).trim().replace(',', '.');
const url = '/api/v1/treasury';

@Component({
  imports: [...UI, MatSlideToggle, MoneyPipe],
  template: `
    <app-page-header [heading]="'nav.treasury' | translate" [subtitle]="'treasury.subtitle' | translate">
      @if (canEdit && view() === 'forecast') {
        <button mat-stroked-button type="button" (click)="setBalance()"><mat-icon>account_balance</mat-icon>{{ 'treasury.setBalance' | translate }}</button>
        <button mat-flat-button type="button" (click)="add()"><mat-icon>add</mat-icon>{{ 'treasury.add' | translate }}</button>
      }
    </app-page-header>
    <div class="chips mb-4" role="group">
      @for (v of views; track v) { <button type="button" [class.on]="view() === v" [attr.aria-pressed]="view() === v" (click)="view.set(v)">{{ 'register.' + v | translate }}</button> }
    </div>

    @if (view() === 'list' && data.data(); as t) {
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div class="chips" role="group">
          @for (s of states; track s) { <button type="button" [class.on]="state() === s" [attr.aria-pressed]="state() === s" (click)="state.set(s)">{{ 'register.' + s | translate }}</button> }
        </div>
        @if (canEdit) { <button mat-flat-button type="button" (click)="edit(null)"><mat-icon>add</mat-icon>{{ 'common.add' | translate }}</button> }
      </div>
      @for (table of tables(t); track table.title) {
        <h2 class="section">{{ table.title | translate }}</h2>
        <mat-card appearance="outlined" class="mb-6">
          <div class="table-scroll">
            <table class="w-full text-sm">
              <thead><tr class="text-start">
                <th scope="col" class="p-2 text-start">{{ 'register.company' | translate }}</th>
                @if (table.dated) { <th scope="col" class="hidden p-2 text-start md:table-cell">{{ 'treasury.dueDate' | translate }}</th> }
                <th scope="col" class="p-2 text-end">{{ 'money.amount' | translate }}</th>
                @if (table.dated) { <th scope="col" class="p-2 text-end">{{ 'register.daysLeft' | translate }}</th> }
                <th scope="col" class="hidden p-2 md:table-cell">{{ 'common.status' | translate }}</th>
                <th scope="col" class="hidden p-2 text-start md:table-cell">{{ 'register.bank' | translate }}</th>
                <th scope="col" class="hidden p-2 md:table-cell"></th>
              </tr></thead>
              <tbody>
                @for (d of table.rows; track d.id) {
                  <tr class="border-t">
                    <th scope="row" class="p-2 text-start font-semibold">
                      @if (canEdit && !d.settledOn) { <button type="button" class="cursor-pointer text-start underline" (click)="edit(d)">{{ d.party }}</button> } @else { {{ d.party }} }
                      <div class="muted font-normal md:hidden">{{ d.dueDate ? format.day(d.dueDate) : '' }} {{ d.bank }}</div>
                      @if (canEdit && !d.settledOn) { <button mat-stroked-button type="button" class="mt-1 md:hidden!" (click)="settle(d)">{{ 'treasury.paid' | translate }}</button> }
                      @if (canEdit && d.settledOn) { <button mat-stroked-button type="button" class="mt-1 md:hidden!" (click)="reopen(d)">{{ 'treasury.undo' | translate }}</button> }
                    </th>
                    @if (table.dated) { <td class="hidden whitespace-nowrap p-2 md:table-cell">{{ d.dueDate ? format.day(d.dueDate) : '' }}</td> }
                    <td class="whitespace-nowrap p-2 text-end">{{ d.amount | money: t.currency }}</td>
                    @if (table.dated) { <td class="p-2 text-end" [class.error-text]="!d.settledOn && left(d, t.today) < 0">{{ d.settledOn ? '' : left(d, t.today) }}</td> }
                    <td class="hidden whitespace-nowrap p-2 text-center md:table-cell"><span class="badge" [attr.data-status]="status(d, t.today).tone">{{ status(d, t.today).label | translate }}</span></td>
                    <td class="hidden p-2 md:table-cell">{{ d.bank }}</td>
                    <td class="hidden whitespace-nowrap p-2 text-end md:table-cell">
                      @if (canEdit) {
                        @if (d.settledOn) { <button mat-icon-button type="button" (click)="reopen(d)" [attr.aria-label]="'treasury.undo' | translate"><mat-icon>undo</mat-icon></button> }
                        @else {
                          <button mat-stroked-button type="button" (click)="settle(d)">{{ 'treasury.paid' | translate }}</button>
                          @if (auth.mayUndo()) { <button mat-icon-button type="button" (click)="cancel(d)" [attr.aria-label]="'money.cancelEntry' | translate"><mat-icon>block</mat-icon></button> }
                        }
                      }
                    </td>
                  </tr>
                } @empty { <tr><td class="p-2" colspan="7"><app-empty icon="receipt_long" /></td></tr> }
              </tbody>
              <tfoot><tr class="border-t font-semibold"><th scope="row" class="p-2 text-start">{{ 'register.total' | translate }}</th>@if (table.dated) { <td></td> }<td class="whitespace-nowrap p-2 text-end">{{ total(table.rows) | money: t.currency }}</td></tr></tfoot>
            </table>
          </div>
        </mat-card>
      }
    }

    @if (view() === 'forecast') {
    <div class="chips mb-4" role="group">
      @for (n of horizons; track n) {
        <button type="button" [class.on]="days() === n" [attr.aria-pressed]="days() === n" (click)="look(n)">{{ 'treasury.next' | translate: { n } }}</button>
      }
    </div>
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    }
    @if (view() === 'forecast' && data.data(); as t) {
      @if (!t.balance) {
        <p class="notice mb-4" role="alert"><mat-icon aria-hidden="true">info</mat-icon>{{ 'treasury.noBalance' | translate }}</p>
      }
      <div class="verdict" [class.short]="t.shortfall" role="status">
        <mat-icon aria-hidden="true">{{ t.shortfall ? 'warning' : 'check_circle' }}</mat-icon>
        <div>
          @if (t.shortfall; as s) {
            <b>{{ 'treasury.runsOut' | translate }} {{ format.day(s.date) }}</b>
            <span>{{ 'treasury.needMore' | translate: { date: format.day(t.until) } }} <strong>{{ s.amount | money: t.currency }}</strong></span>
          } @else {
            <b>{{ 'treasury.enough' | translate }}</b>
            <span>{{ 'treasury.until' | translate }} {{ format.day(t.until) }}</span>
          }
        </div>
      </div>

      <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-4">
        <div class="tile"><span class="icon-tile"><mat-icon>account_balance</mat-icon></span><span class="muted">{{ 'treasury.available' | translate }}</span><b>{{ t.available | money: t.currency }}</b>
          @if (t.balance; as b) { <small>{{ 'treasury.enteredOn' | translate }} {{ format.day(b.date) }}</small> }</div>
        <div class="tile" data-status="PENDING"><span class="icon-tile"><mat-icon>north_east</mat-icon></span><span class="muted">{{ 'treasury.toPay' | translate }}</span><b>{{ t.toPay | money: t.currency }}</b><small>{{ 'treasury.ofWhichWages' | translate }}: {{ t.wages | money: t.currency }}</small></div>
        <div class="tile" data-status="ACTIVE"><span class="icon-tile"><mat-icon>south_west</mat-icon></span><span class="muted">{{ 'treasury.toReceive' | translate }}</span><b>{{ t.toReceive | money: t.currency }}</b></div>
        <div class="tile"><span class="icon-tile"><mat-icon>savings</mat-icon></span><span class="muted">{{ 'treasury.after' | translate }}</span><b [class.error-text]="+t.after < 0">{{ t.after | money: t.currency }}</b></div>
      </div>

      <mat-card appearance="outlined" class="mt-4 p-5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="section">{{ 'treasury.coming' | translate }}</h2>
          <mat-slide-toggle [checked]="wages()" (change)="wages.set($event.checked)">{{ 'treasury.showWages' | translate }}</mat-slide-toggle>
        </div>
        @for (e of t.events; track $index) {
          @if (e.due || wages()) {
          <div class="row flex-wrap" [class.below]="+e.balanceAfter < 0">
            <span class="w-28 font-semibold">{{ format.day(e.date) }}</span>
            <div class="min-w-40 flex-1">
              @if (e.due; as d) {
                <div class="row-title">{{ d.party }}</div>
                <div class="muted text-xs">{{ 'treasury.kind_' + d.kind | translate }}@if (d.number) { · {{ d.number }} }@if (d.note) { · {{ d.note }} }
                  @if (e.overdue) { <span class="badge" data-status="DELAYED">{{ 'treasury.late' | translate }} {{ format.day(d.dueDate!) }}</span> }</div>
              } @else {
                <div class="row-title">{{ 'treasury.wages' | translate: { n: e.workers } }}</div>
                <div class="muted text-xs">{{ (e.estimated ? 'treasury.estimate' : 'treasury.owedNow') | translate }}</div>
              }
            </div>
            <div class="w-40 text-end"><b [class.in]="e.direction === 'RECEIVE'"><span dir="ltr">{{ e.direction === 'RECEIVE' ? '+' : '−' }}</span> {{ e.amount | money: t.currency }}</b>
              <div class="text-xs" [class.error-text]="+e.balanceAfter < 0" [class.muted]="+e.balanceAfter >= 0">{{ 'treasury.left' | translate }} {{ e.balanceAfter | money: t.currency }}</div></div>
            <div class="flex w-40 justify-end gap-1">
              @if (e.due && canEdit) {
                <button mat-stroked-button type="button" (click)="settle(e.due)">{{ (e.direction === 'PAY' ? 'treasury.paid' : 'treasury.received') | translate }}</button>
                @if (auth.mayUndo()) { <button mat-icon-button type="button" (click)="cancel(e.due)" [attr.aria-label]="'money.cancelEntry' | translate" [matTooltip]="'money.cancelEntry' | translate"><mat-icon>block</mat-icon></button> }
              }
            </div>
          </div>
          }
        } @empty { <app-empty icon="event_available" /> }
      </mat-card>

      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        @for (list of [{ title: 'treasury.later', items: t.later }, { title: 'treasury.done', items: t.done }]; track list.title) {
          <mat-card appearance="outlined" class="p-5">
            <h2 class="section">{{ list.title | translate }}</h2>
            <div class="max-h-96 overflow-auto">
              @for (d of list.items; track d.id) {
                <div class="row">
                  <div class="min-w-0 flex-1"><div class="row-title">{{ d.party }}</div>
                    <div class="muted text-xs">{{ 'treasury.kind_' + d.kind | translate }} · {{ format.day((d.settledOn ?? d.dueDate)!) }}</div></div>
                  <b [class.in]="d.direction === 'RECEIVE'">{{ d.amount | money: t.currency }}</b>
                  @if (canEdit) {
                    @if (d.settledOn) { <button mat-icon-button type="button" (click)="reopen(d)" [attr.aria-label]="'treasury.undo' | translate" [matTooltip]="'treasury.undo' | translate"><mat-icon>undo</mat-icon></button> }
                    @else { @if (auth.mayUndo()) { <button mat-icon-button type="button" (click)="cancel(d)" [attr.aria-label]="'money.cancelEntry' | translate" [matTooltip]="'money.cancelEntry' | translate"><mat-icon>block</mat-icon></button> } }
                  }
                </div>
              } @empty { <app-empty icon="receipt_long" /> }
            </div>
          </mat-card>
        }
      </div>
    }`,
})
export class TreasuryPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  readonly canEdit = inject(AuthService).can('payments.create');
  readonly format = dates();
  readonly views = ['list', 'forecast'] as const;
  readonly view = signal<'list' | 'forecast'>('list');
  readonly states = ['open', 'settled', 'all'] as const;
  readonly state = signal<'open' | 'settled' | 'all'>('open');
  readonly horizons = [30, 60, 90];
  readonly days = signal(30);
  /** Only hides the lines; the amounts left always include wages. */
  readonly wages = signal(true);
  readonly data = new Fetched<Treasury>(() => `${url}?days=${this.days()}`);

  constructor() {
    void this.data.load();
  }

  /** The traites by date, then what is owed with no date yet: the two blocks of the sheet. */
  tables(t: Treasury): { title: string; dated: boolean; rows: Due[] }[] {
    const state = this.state();
    const rows = t.register.filter((d) => state === 'all' || !!d.settledOn === (state === 'settled'));
    const undated = rows.filter((d) => !d.dueDate);
    return [
      { title: 'register.dated', dated: true, rows: rows.filter((d) => d.dueDate) },
      ...(undated.length ? [{ title: 'register.undated', dated: false, rows: undated }] : []),
    ];
  }

  left(d: Due, today: string): number {
    return Math.round((Date.parse(d.dueDate!) - Date.parse(today)) / 86_400_000);
  }

  status(d: Due, today: string): { label: string; tone: string } {
    if (d.settledOn) return { label: 'register.paid', tone: 'DRAFT' };
    return d.dueDate && this.left(d, today) < 0 ? { label: 'register.late', tone: 'DELAYED' } : { label: 'register.running', tone: 'ACTIVE' };
  }

  total(rows: Due[]): string {
    // In millimes, so that adding does not drift.
    return (rows.reduce((sum, d) => sum + Math.round(Number(d.amount) * 1000), 0) / 1000).toFixed(3);
  }

  /** The columns of the sheet and nothing more. */
  async edit(d: Due | null): Promise<void> {
    const saved = await this.form({
      title: d ? 'common.edit' : 'common.add',
      fields: [
        { name: 'party', label: 'register.company', value: d?.party ?? '', validators: req, wide: true },
        { name: 'amount', label: 'money.amount', value: d?.amount ?? '', validators: [...req, Validators.pattern(/^\s*\d{1,15}([.,]\d{1,3})?\s*$/)] },
        { name: 'dueDate', label: 'register.dueOptional', type: 'date', value: d?.dueDate ?? '' },
        { name: 'bank', label: 'register.bank', value: d?.bank ?? '', wide: true },
      ],
      save: (v) => {
        const body = { party: v['party'], amount: decimal(v['amount']), dueDate: v['dueDate'] || undefined, bank: v['bank'] };
        return firstValueFrom(d
          ? this.http.patch(`${url}/dues/${d.id}`, body)
          : this.http.post(`${url}/dues`, { ...body, direction: 'PAY', kind: body.dueDate ? 'TRAITE' : 'OTHER' }));
      },
    });
    if (saved) await this.data.load();
  }

  look(n: number): void {
    this.days.set(n);
    void this.data.load();
  }

  async add(): Promise<void> {
    const saved = await this.form({
      title: 'treasury.add',
      fields: [
        { name: 'direction', label: 'treasury.direction', type: 'select', value: 'PAY', validators: req, options: ['PAY', 'RECEIVE'].map((v) => ({ value: v, labelKey: `treasury.direction_${v}` })) },
        { name: 'kind', label: 'treasury.kind', type: 'select', value: 'TRAITE', validators: req, options: ['TRAITE', 'CHEQUE', 'OTHER'].map((v) => ({ value: v, labelKey: `treasury.kind_${v}` })) },
        { name: 'party', label: 'treasury.party', value: '', validators: req, wide: true },
        { name: 'amount', label: 'money.amount', value: '', validators: [...req, Validators.pattern(/^\s*\d{1,15}([.,]\d{1,3})?\s*$/)] },
        { name: 'dueDate', label: 'treasury.dueDate', type: 'date', value: today(), validators: req },
        { name: 'number', label: 'treasury.number' },
        { name: 'months', label: 'treasury.months', type: 'number', value: '1', validators: [...req, Validators.min(1), Validators.max(36)] },
        { name: 'note', label: 'common.note', wide: true },
      ],
      save: (v) => firstValueFrom(this.http.post(`${url}/dues`, { ...v, amount: decimal(v['amount']), months: Number(v['months']) })),
    });
    if (saved) await this.data.load();
  }

  async setBalance(): Promise<void> {
    const saved = await this.form({
      title: 'treasury.setBalance',
      fields: [{ name: 'amount', label: 'treasury.balanceLabel', value: this.data.data()?.balance ? this.data.data()!.available : '', validators: [...req, Validators.pattern(/^\s*-?\d{1,15}([.,]\d{1,3})?\s*$/)], wide: true }],
      save: (v) => firstValueFrom(this.http.put(`${url}/balance`, { amount: decimal(v['amount']) })),
    });
    if (saved) await this.data.load();
  }

  async settle(d: Due): Promise<void> {
    const saved = await this.form({
      title: d.direction === 'PAY' ? 'treasury.paid' : 'treasury.received',
      fields: [{ name: 'date', label: 'common.date', type: 'date', value: today(), validators: req, wide: true }],
      save: (v) => firstValueFrom(this.http.post(`${url}/dues/${d.id}/settle`, v)),
    });
    if (saved) await this.data.load();
  }

  async reopen(d: Due): Promise<void> {
    await firstValueFrom(this.http.post(`${url}/dues/${d.id}/reopen`, {}));
    await this.data.load();
  }

  async cancel(d: Due): Promise<void> {
    const saved = await this.form({
      title: 'money.cancelEntry',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: [...req, Validators.minLength(2)], wide: true }],
      save: (v) => firstValueFrom(this.http.post(`${url}/dues/${d.id}/cancel`, v)),
    });
    if (saved) await this.data.load();
  }
}
