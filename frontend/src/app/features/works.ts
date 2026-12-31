import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Validators } from '@angular/forms';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Work, WorkCases, Works } from '../core/operations';
import { NotifyService } from '../core/notify.service';
import { Fetched } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { amount, decimal, methodField, normalised, pattern, req, today } from './money';

const some = (value: string) => Number(value) !== 0;
/** Millimes, so that adding and taking away do not drift. */
const milli = (value: string) => Math.round(Number(value) * 1000);
const executed = (w: Work) => w.status === 'executedPaid' || w.status === 'executedUnpaid';
const paid = (w: Work) => w.status === 'executedPaid' || w.status === 'advance';

/** The works of the market and the extra ones, ticked as done and paid, and what the project leaves. */
@Component({
  selector: 'app-works',
  imports: [...UI, MoneyPipe],
  template: `
    <app-state [loading]="works.loading() && !works.data()" [error]="works.error()" (retry)="reload()" />
    @if (works.data(); as w) {
      @for (section of sections(); track section.title) {
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 class="section m-0">{{ section.title | translate }}</h2>
          @if (can('invoices.create')) { <button mat-flat-button type="button" (click)="edit(null, section.supplement)"><mat-icon>add</mat-icon>{{ section.add | translate }}</button> }
        </div>
        <mat-card appearance="outlined" class="mb-6">
          <table class="w-full text-sm">
            <thead><tr>
              <th scope="col" class="p-2 text-start">{{ 'works.name' | translate }}</th>
              <th scope="col" class="hidden p-2 text-end sm:table-cell">{{ 'money.amount' | translate }}</th>
              <th scope="col" class="w-20 p-2">{{ 'works.executed' | translate }}</th>
              <th scope="col" class="w-20 p-2">{{ 'works.paid' | translate }}</th>
              <th scope="col" class="w-12 p-2"></th>
            </tr></thead>
            <tbody>
              @for (i of section.rows; track i.id) {
                <tr class="border-t">
                  <th scope="row" class="p-2 text-start font-semibold">
                    <span [class.line-through]="i.voided">{{ i.name }}</span>
                    <span class="muted block text-xs font-normal">{{ detail(i) }}</span>
                    <span class="block font-normal sm:hidden">{{ i.total | money: w.currency }}</span>
                  </th>
                  <td class="hidden whitespace-nowrap p-2 text-end sm:table-cell">{{ i.total | money: w.currency }}</td>
                  <td class="p-2 text-center">
                    @if (!i.voided) { <mat-checkbox [checked]="isExecuted(i)" [disabled]="!can('invoices.update') || busy()" [aria-label]="('works.executed' | translate) + ' · ' + i.name" (change)="tick(i, $event.source, $event.checked, isPaid(i))" /> }
                  </td>
                  <td class="p-2 text-center">
                    @if (!i.voided) { <mat-checkbox [checked]="isPaid(i)" [disabled]="!can('invoices.update') || busy()" [aria-label]="('works.paid' | translate) + ' · ' + i.name" (change)="tick(i, $event.source, isExecuted(i), $event.checked)" /> }
                  </td>
                  <td class="p-2 text-end">
                    @if (!i.voided && (can('invoices.update') || can('invoices.delete') || can('payments.create'))) {
                      <button mat-icon-button type="button" [matMenuTriggerFor]="menu" [attr.aria-label]="('common.actions' | translate) + ' · ' + i.name"><mat-icon>more_vert</mat-icon></button>
                      <mat-menu #menu="matMenu">
                        @if (can('invoices.update')) {
                          <button mat-menu-item type="button" (click)="edit(i, i.supplement)"><mat-icon>edit</mat-icon>{{ 'common.edit' | translate }}</button>
                          <button mat-menu-item type="button" (click)="progress(i)"><mat-icon>construction</mat-icon>{{ 'works.progress' | translate }}</button>
                        }
                        @if (some(i.outstanding) && can('payments.create')) { <button mat-menu-item type="button" (click)="pay(i)"><mat-icon>price_check</mat-icon>{{ 'money.recordPayment' | translate }}</button> }
                        @if (can('invoices.delete')) { <button mat-menu-item type="button" (click)="cancel(i)"><mat-icon>block</mat-icon>{{ 'money.cancelEntry' | translate }}</button> }
                      </mat-menu>
                    }
                  </td>
                </tr>
              } @empty { <tr class="border-t"><td class="muted p-3" colspan="5">{{ 'works.none' | translate }}</td></tr> }
            </tbody>
            @if (some(section.totals.total)) {
              <tfoot><tr class="border-t font-semibold">
                <th scope="row" class="p-2 text-start">{{ 'works.sum' | translate }}<span class="block font-normal sm:hidden">{{ section.totals.total | money: w.currency }}</span></th>
                <td class="hidden whitespace-nowrap p-2 text-end sm:table-cell">{{ section.totals.total | money: w.currency }}</td>
                <td class="p-2 text-center">{{ share(section.totals, 'executed') }}%</td>
                <td class="p-2 text-center">{{ share(section.totals, 'paid') }}%</td>
                <td></td>
              </tr></tfoot>
            }
          </table>
        </mat-card>
      }

      <h2 class="section">{{ 'works.results' | translate }}</h2>
      <mat-card appearance="outlined" class="p-4">
        <dl class="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
          <dt>{{ 'works.marketTotal' | translate }}</dt><dd class="m-0 text-end font-bold">{{ w.all.total | money: w.currency }}</dd>
          <dt>{{ 'works.marketRest' | translate }}</dt><dd class="m-0 text-end">{{ w.all.notExecuted | money: w.currency }}</dd>
          <dt>{{ 'works.waiting' | translate }}</dt><dd class="m-0 text-end">{{ w.all.executedUnpaid | money: w.currency }}</dd>
          <dt class="border-t pt-2">{{ 'works.received' | translate }}</dt><dd class="m-0 border-t pt-2 text-end">{{ received(w) | money: w.currency }}</dd>
          @if (costs.data(); as c) {
            <dt>− {{ 'works.expenses' | translate }}</dt><dd class="m-0 text-end">{{ c.spent | money: w.currency }}</dd>
            <dt class="border-t pt-2 text-lg font-bold">= {{ 'works.result' | translate }}</dt>
            <dd class="m-0 border-t pt-2 text-end text-lg font-bold" [class.error-text]="result(w, c.spent).startsWith('-')">{{ result(w, c.spent) | money: w.currency }}</dd>
          }
        </dl>
      </mat-card>
      @if (some(w.unassigned)) {
        <p class="notice info mt-4"><mat-icon aria-hidden="true">info</mat-icon><span>{{ 'works.unassigned' | translate: { amount: show(w.unassigned) } }}</span></p>
      }
      @if (some(w.contractValue) && some(w.contract.total) && w.contractValue !== w.contract.total) {
        <p class="notice info mt-4"><mat-icon aria-hidden="true">info</mat-icon><span>{{ 'works.mismatch' | translate: { works: show(w.contract.total), contract: show(w.contractValue) } }}</span></p>
      }
    }`,
})
export class WorksView implements OnInit {
  readonly projectId = input.required<string>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly translate = inject(TranslateService);
  private readonly form = formOpener();
  private readonly formatted = new MoneyPipe(); // field initialiser, so injection works
  readonly works = new Fetched<Works>(() => this.url());
  /** Everything spent on the project, workers included. */
  readonly costs = new Fetched<{ spent: string }>(() => `/api/v1/projects/${this.projectId()}/money`);
  readonly busy = signal(false);
  readonly some = some;
  readonly isExecuted = executed;
  readonly isPaid = paid;

  readonly sections = computed(() => [false, true].map((supplement) => {
    const data = this.works.data();
    return {
      supplement, title: supplement ? 'works.extra' : 'works.market', add: supplement ? 'works.addSupplement' : 'works.add',
      rows: (data?.items ?? []).filter((i) => i.supplement === supplement),
      totals: (supplement ? data?.supplements : data?.contract)!,
    };
  }));

  ngOnInit(): void {
    void this.reload();
  }

  async reload(): Promise<void> {
    await Promise.all([this.works.load(), this.costs.load()]);
  }

  can(permission: string): boolean {
    return this.auth.can(permission, this.projectId());
  }

  /** How much of the amount is done, or paid. */
  share(cases: WorkCases, what: 'executed' | 'paid'): number | string {
    const part = milli(cases.executedPaid) + milli(what === 'executed' ? cases.executedUnpaid : cases.advance);
    return Number.isNaN(part) ? '•••' : Math.round((part / milli(cases.total)) * 100);
  }

  received(w: Works): string {
    return ((milli(w.all.executedPaid) + milli(w.all.advance)) / 1000).toFixed(3);
  }

  result(w: Works, spent: string): string {
    return ((milli(this.received(w)) - milli(spent)) / 1000).toFixed(3);
  }

  detail(w: Work): string {
    if (w.voided) return `${this.word('money.cancelled')}: ${w.voidReason}`;
    return [w.quantity && `${Number(w.quantity)} ${w.unit ?? ''} × ${this.show(w.price)}`, w.note].filter(Boolean).join(' · ');
  }

  /** The two boxes are the four states of a work. */
  async tick(w: Work, box: { checked: boolean }, done: boolean, settled: boolean): Promise<void> {
    const status: Work['status'] = done ? (settled ? 'executedPaid' : 'executedUnpaid') : settled ? 'advance' : 'notExecuted';
    this.busy.set(true);
    try {
      await firstValueFrom(this.http.post(`${this.url()}/${w.id}/status`, { status }));
      await this.works.load();
    } catch (error) {
      box.checked = !box.checked;
      this.notify.error(error);
    } finally {
      this.busy.set(false);
    }
  }

  show(value: string): string {
    return this.formatted.transform(value, this.works.data()?.currency ?? 'TND');
  }

  async edit(w: Work | null, supplement: boolean): Promise<void> {
    await this.save({
      title: w ? 'common.edit' : supplement ? 'works.addSupplement' : 'works.add',
      fields: [
        { name: 'name', label: 'works.name', value: w?.name, validators: req, wide: true },
        { name: 'quantity', label: 'works.quantity', value: w?.quantity, validators: [pattern] },
        { name: 'unit', label: 'works.unit', value: w?.unit },
        { name: 'price', label: 'works.priceField', value: w?.price, validators: amount },
        { name: 'date', label: 'works.date', type: 'date', value: w?.date ?? today(), validators: req },
        { name: 'note', label: 'common.note', type: 'textarea', value: w?.note, wide: true },
      ],
      save: (v) => {
        const body = { ...v, price: decimal(v['price']), quantity: v['quantity'] ? decimal(v['quantity']) : null };
        return firstValueFrom(w ? this.http.patch(`${this.url()}/${w.id}`, body) : this.http.post(this.url(), { ...body, supplement }));
      },
    });
  }

  async progress(w: Work): Promise<void> {
    await this.save({
      title: 'works.progress',
      fields: [{ name: 'executed', label: w.quantity ? 'works.executedQuantity' : 'works.executedPercent', value: w.executed, wide: true,
        validators: [Validators.required, pattern] }],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/${w.id}/progress`, { executed: decimal(v['executed']) })),
    });
  }

  async pay(w: Work): Promise<void> {
    await this.save({
      title: 'money.recordPayment',
      fields: [
        { name: 'amount', label: 'money.amount', value: w.outstanding, validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        methodField(),
        { name: 'dueDate', label: 'quick.traiteDue', type: 'date', showIf: (v) => v['method'] === 'TRAITE' },
        { name: 'reference', label: 'money.reference' },
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => firstValueFrom(this.http.post(`/api/v1/projects/${this.projectId()}/payments`, { ...normalised(v), workItemId: w.id })),
    });
  }

  async cancel(w: Work): Promise<void> {
    await this.save({
      title: 'money.cancelEntry',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: [...req, Validators.minLength(2)], wide: true }],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/${w.id}/cancel`, v)),
    });
  }

  private async save(spec: Parameters<typeof this.form>[0]): Promise<void> {
    if (await this.form(spec)) await this.reload();
  }

  private word(key: string): string {
    return this.translate.instant(key) as string;
  }

  private url(): string {
    return `/api/v1/projects/${this.projectId()}/works`;
  }
}
