import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, input } from '@angular/core';
import { Validators } from '@angular/forms';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Work, WorkCases, Works } from '../core/operations';
import { Column, DataTable, Fetched, RowAction } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { amount, decimal, methodField, normalised, pattern, req, today } from './money';

const PARTS = ['executedPaid', 'executedUnpaid', 'notExecuted', 'advance'] as const;
/** Status codes the stylesheet already colours. */
const TONE = { executedPaid: 'ACTIVE', executedUnpaid: 'PENDING', notExecuted: null, advance: 'PLANNING' } as const;
const ICON = { executedPaid: 'task_alt', executedUnpaid: 'hourglass_top', notExecuted: 'construction', advance: 'fast_forward' } as const;
const some = (value: string) => Number(value) !== 0;

/** What the project brings in: the contract and its supplements, split by what is done and what is paid. */
@Component({
  selector: 'app-works',
  imports: [...UI, MoneyPipe, DataTable],
  template: `
    <app-state [loading]="works.loading() && !works.data()" [error]="works.error()" (retry)="works.load()" />
    @if (works.data(); as w) {
      <mat-card appearance="outlined" class="p-5">
        <div class="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div class="muted text-sm">{{ 'works.total' | translate }}</div>
            <div class="text-2xl font-bold">{{ w.all.total | money: w.currency }}</div>
          </div>
          <div class="muted text-sm">
            {{ 'works.contract' | translate }} <b>{{ w.contract.total | money: w.currency }}</b> · {{ 'works.supplements' | translate }} <b>{{ w.supplements.total | money: w.currency }}</b>
          </div>
        </div>
        @if (some(w.all.total)) {
          <div class="split mt-4" aria-hidden="true">
            @for (part of parts(); track part) { @if (some(w.all[part])) { <span [attr.data-status]="tone[part]" [style.flex-grow]="share(w.all, part)"></span> } }
          </div>
        }
      </mat-card>
      <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        @for (part of parts(); track part) {
          <div class="tile" [attr.data-status]="tone[part]"><span class="icon-tile"><mat-icon>{{ icon[part] }}</mat-icon></span>
            <span class="muted">{{ 'works.' + part | translate }}</span><b>{{ w.all[part] | money: w.currency }}</b></div>
        }
      </div>
      @if (some(w.unassigned)) {
        <p class="notice info mt-4"><mat-icon aria-hidden="true">info</mat-icon><span>{{ 'works.unassigned' | translate: { amount: show(w.unassigned) } }}</span></p>
      }
      @if (some(w.contractValue) && some(w.contract.total) && w.contractValue !== w.contract.total) {
        <p class="notice info mt-4"><mat-icon aria-hidden="true">info</mat-icon><span>{{ 'works.mismatch' | translate: { works: show(w.contract.total), contract: show(w.contractValue) } }}</span></p>
      }
      @for (section of sections(); track section.title) {
        <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
          <div><h2 class="section m-0">{{ section.title | translate }}</h2><p class="muted m-0 mt-1 text-sm">{{ section.hint | translate }}</p></div>
          @if (can('invoices.create')) { <button mat-flat-button type="button" (click)="edit(null, section.supplement)"><mat-icon>add</mat-icon>{{ section.add | translate }}</button> }
        </div>
        <mat-card appearance="outlined"><app-table [rows]="section.rows" [columns]="columns()" [actions]="actions" /></mat-card>
      }
    }`,
})
export class WorksView implements OnInit {
  readonly projectId = input.required<string>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly translate = inject(TranslateService);
  private readonly form = formOpener();
  private readonly formatted = new MoneyPipe(); // field initialiser, so injection works
  readonly works = new Fetched<Works>(() => this.url());
  readonly tone = TONE;
  readonly icon = ICON;
  readonly some = some;

  /** An advance is the exception, so it only takes space when there is one. */
  readonly parts = computed(() => PARTS.filter((p) => p !== 'advance' || some(this.works.data()?.all.advance ?? '0')));
  readonly sections = computed(() => [false, true].map((supplement) => {
    const key = supplement ? 'supplements' : 'contract';
    return { supplement, title: `works.${key}`, hint: `works.${key}Hint`, add: supplement ? 'works.addSupplement' : 'works.add', rows: (this.works.data()?.items ?? []).filter((i) => i.supplement === supplement) };
  }));

  /** The first cell carries the unit price and the note, and the split of a work that is partly done or paid. */
  readonly columns = computed<Column<Work>[]>(() => [
    { label: 'works.name', value: (w) => [w.name, w.quantity && `${Number(w.quantity)} ${w.unit ?? ''} × ${this.show(w.price)}`, w.voided ? `${this.word('money.cancelled')}: ${w.voidReason}` : w.note, this.breakdown(w)].filter(Boolean).join(' · ') },
    { label: 'works.amount', value: (w) => this.show(w.total) },
    { label: 'works.done', value: (w) => (w.quantity ? `${w.percent}% (${Number(w.executed)} ${w.unit ?? ''})` : `${w.percent}%`) },
    {
      label: 'common.status',
      value: (w) => (w.voided ? '' : this.word(`works.${this.statusOf(w) ?? 'partial'}`)),
      badge: (w) => (w.voided ? '' : TONE[this.statusOf(w) ?? 'executedUnpaid'] ?? 'NONE'),
    },
  ]);
  readonly actions: RowAction<Work>[] = [
    { icon: 'flag', label: 'works.setStatus', show: (w) => !w.voided && this.can('invoices.update'), run: (w) => void this.setStatus(w) },
    { icon: 'construction', label: 'works.progress', show: (w) => !w.voided && this.can('invoices.update'), run: (w) => void this.progress(w) },
    { icon: 'price_check', label: 'money.recordPayment', show: (w) => !w.voided && some(w.outstanding) && this.can('payments.create'), run: (w) => void this.pay(w) },
    { icon: 'edit', label: 'common.edit', show: (w) => !w.voided && this.can('invoices.update'), run: (w) => void this.edit(w, w.supplement) },
    { icon: 'block', label: 'money.cancelEntry', show: (w) => !w.voided && this.can('invoices.delete'), run: (w) => void this.cancel(w) },
  ];

  ngOnInit(): void {
    void this.works.load();
  }

  can(permission: string): boolean {
    return this.auth.can(permission, this.projectId());
  }

  /** For the bar only; every figure that is read comes from the server. */
  share(cases: WorkCases, part: keyof WorkCases): number {
    return Number(cases[part]) / Number(cases.total);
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

  /** The status that covers the whole work, or null when it is only partly done or paid. */
  statusOf(w: Work): (typeof PARTS)[number] | null {
    return PARTS.find((part) => Number(w[part]) === Number(w.total)) ?? null;
  }

  private breakdown(w: Work): string {
    if (w.voided || this.statusOf(w)) return '';
    return PARTS.filter((part) => some(w[part])).map((part) => `${this.word(`works.${part}`)} : ${this.show(w[part])}`).join(' · ');
  }

  async setStatus(w: Work): Promise<void> {
    // The paid statuses record a payment, which needs its own right.
    const options = PARTS.filter((part) => this.can('payments.create') || part === 'executedUnpaid' || part === 'notExecuted');
    await this.save({
      title: 'works.setStatus',
      fields: [
        { name: 'status', label: 'common.status', type: 'select', value: this.statusOf(w), validators: req, wide: true,
          options: options.map((part) => ({ value: part, labelKey: `works.${part}` })) },
        { name: 'date', label: 'works.paymentDate', type: 'date', value: today(), validators: req },
        methodField(),
      ],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/${w.id}/status`, v)),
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
        // What is done and unpaid is what is normally being paid.
        { name: 'amount', label: 'money.amount', value: some(w.executedUnpaid) ? w.executedUnpaid : w.outstanding, validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        methodField(),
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
    if (await this.form(spec)) await this.works.load();
  }

  private word(key: string): string {
    return this.translate.instant(key) as string;
  }

  private url(): string {
    return `/api/v1/projects/${this.projectId()}/works`;
  }
}
