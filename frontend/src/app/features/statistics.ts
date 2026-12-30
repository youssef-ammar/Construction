import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Statistics } from '../core/operations';
import { Fetched } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { req, today } from './money';

/** For each project: traites to watch, what is waiting and what is paid, then work by work. */
@Component({
  imports: [...UI, MoneyPipe],
  template: `
    <app-page-header [heading]="'nav.statistics' | translate" [subtitle]="'statistics.hint' | translate" />
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    @if (data.data(); as d) {
      @if (d.traites.length) {
        <h2 class="section">{{ 'statistics.traites' | translate }}</h2>
        <mat-card appearance="outlined" class="mb-6">
          @for (t of d.traites; track t.id) {
            <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div class="min-w-0">
                <div class="font-medium">{{ t.party }} · {{ t.amount | money: d.currency }}</div>
                <div class="text-xs" [class.error-text]="t.late" [class.muted]="!t.late">{{ (t.late ? 'treasury.late' : 'treasury.dueDate') | translate }} {{ t.dueDate }}@if (t.project) { · {{ t.project }} }</div>
              </div>
              @if (auth.can('payments.create')) { <button mat-stroked-button type="button" (click)="paid(t.id)">{{ 'statistics.markPaid' | translate }}</button> }
            </div>
          }
        </mat-card>
      }
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        @for (p of cards(d); track p.id) {
          <mat-card appearance="outlined" class="p-4">
            <h2 class="section">{{ p.name ?? ('overview.noProject' | translate) }}</h2>
            <div class="muted text-sm">{{ 'categories.EXPENSE' | translate }}</div>
            <dl class="m-0 mb-3">
              <div class="flex justify-between gap-2"><dt>{{ 'statistics.alert' | translate }}</dt><dd class="m-0 font-semibold" [class.error-text]="+p.expenses.alert > 0">{{ p.expenses.alert | money: d.currency }}</dd></div>
              <div class="flex justify-between gap-2"><dt>{{ 'statistics.waiting' | translate }}</dt><dd class="m-0 font-semibold">{{ p.expenses.waiting | money: d.currency }}</dd></div>
              <div class="flex justify-between gap-2"><dt>{{ 'money.paid' | translate }}</dt><dd class="m-0 font-semibold">{{ p.expenses.paid | money: d.currency }}</dd></div>
            </dl>
            <div class="muted text-sm">{{ 'statistics.revenues' | translate }}</div>
            <dl class="m-0">
              <div class="flex justify-between gap-2"><dt>{{ 'statistics.waiting' | translate }}</dt><dd class="m-0 font-semibold">{{ p.revenues.waiting | money: d.currency }}</dd></div>
              <div class="flex justify-between gap-2"><dt>{{ 'money.paid' | translate }}</dt><dd class="m-0 font-semibold">{{ p.revenues.paid | money: d.currency }}</dd></div>
            </dl>
            @if (p.works.length) {
              <details class="mt-3">
                <summary class="cursor-pointer">{{ 'statistics.byWork' | translate }}</summary>
                @for (w of p.works; track w.id) {
                  <div class="mt-2">
                    <div class="font-medium">{{ w.name }}</div>
                    <div class="muted text-sm">{{ 'quick.expense' | translate }} {{ w.spent | money: d.currency }} · {{ 'quick.revenue' | translate }} {{ w.received | money: d.currency }}</div>
                  </div>
                }
              </details>
            }
          </mat-card>
        } @empty { <app-empty icon="bar_chart" /> }
      </div>
    }`,
})
export class StatisticsPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  readonly data = new Fetched<Statistics>(() => '/api/v1/finance/statistics');

  constructor() {
    void this.data.load();
  }

  /** The projects, then what belongs to none of them if there is anything there. */
  cards(d: Statistics): (Omit<Statistics['projects'][number], 'name'> & { name: string | null })[] {
    const { expenses, revenues } = d.company;
    const any = [...Object.values(expenses), ...Object.values(revenues)].some(Number);
    return [...d.projects, ...(any ? [{ id: '', name: null, works: [], expenses, revenues }] : [])];
  }

  async paid(id: string): Promise<void> {
    const saved = await this.form({
      title: 'statistics.markPaid',
      fields: [{ name: 'date', label: 'common.date', type: 'date', value: today(), validators: req, wide: true }],
      save: (v) => firstValueFrom(this.http.post(`/api/v1/treasury/dues/${id}/settle`, v)),
    });
    if (saved) await this.data.load();
  }
}
