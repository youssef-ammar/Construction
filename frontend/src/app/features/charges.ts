import { HttpClient } from '@angular/common/http';
import { Component, OnInit, inject, output } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { RecurringCharge, RecurringCharges } from '../core/operations';
import { Column, DataTable, Fetched, RowAction } from '../shared/data';
import { Field, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { amount, normalised, req, today } from './money';

/** Suppliers and site workers have their own screens, so these are what is left. */
const CATEGORIES = ['OTHER', 'LABOUR', 'EQUIPMENT', 'TRANSPORT'];

/** Rent, office salaries and the like: entered once, then an expense to pay every month. */
@Component({
  selector: 'app-charges',
  imports: [...UI, MoneyPipe, DataTable],
  template: `
    <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="section m-0">{{ 'charges.title' | translate }}</h2>
        <p class="muted m-0 mt-1 text-sm">{{ 'charges.hint' | translate }}</p>
        @if (charges.data(); as c) { <p class="m-0 mt-1 text-sm">{{ 'charges.total' | translate }} <b>{{ c.total | money: c.currency }}</b></p> }
      </div>
      @if (can('expenses.create')) { <button mat-flat-button type="button" (click)="edit(null)"><mat-icon>add</mat-icon>{{ 'charges.add' | translate }}</button> }
    </div>
    <app-state [loading]="charges.loading() && !charges.data()" [error]="charges.error()" (retry)="charges.load()" />
    @if (charges.data(); as c) { <mat-card appearance="outlined"><app-table [rows]="c.items" [columns]="columns" [actions]="actions" /></mat-card> }`,
})
export class Charges implements OnInit {
  /** The expenses or totals may have changed. */
  readonly changed = output<void>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly formatted = new MoneyPipe(); // field initialiser, so injection works
  readonly charges = new Fetched<RecurringCharges>(() => '/api/v1/finance/charges');

  readonly columns: Column<RecurringCharge>[] = [
    { label: 'charges.name', value: (c) => [c.name, c.note].filter(Boolean).join(' · ') },
    { label: 'money.amount', value: (c) => this.formatted.transform(c.amount, this.charges.data()?.currency ?? 'TND') },
    { label: 'charges.day', value: (c) => Number(c.firstDate.slice(8)) },
  ];
  readonly actions: RowAction<RecurringCharge>[] = [
    { icon: 'edit', label: 'common.edit', show: () => this.can('expenses.update'), run: (c) => void this.edit(c) },
    { icon: 'event_busy', label: 'charges.stop', show: () => this.can('expenses.delete'), run: (c) => void this.stop(c) },
  ];

  ngOnInit(): void {
    void this.charges.load();
  }

  can(permission: string): boolean {
    return this.auth.can(permission);
  }

  async edit(charge: RecurringCharge | null): Promise<void> {
    const first: Field[] = charge ? [] : [{ name: 'firstDate', label: 'charges.firstDate', type: 'date', value: today(), validators: req }];
    const saved = await this.form({
      title: charge ? 'common.edit' : 'charges.add',
      fields: [
        { name: 'name', label: 'charges.name', value: charge?.name, validators: req, wide: true },
        { name: 'amount', label: 'charges.amount', value: charge?.amount, validators: amount },
        { name: 'category', label: 'money.category', type: 'select', value: charge?.category ?? 'OTHER', validators: req,
          options: CATEGORIES.map((c) => ({ value: c, labelKey: `expenseCategory.${c}` })) },
        ...first,
        { name: 'note', label: 'common.note', type: 'textarea', value: charge?.note, wide: true },
      ],
      save: (v) => firstValueFrom(charge
        ? this.http.patch(`/api/v1/finance/charges/${charge.id}`, normalised(v))
        : this.http.post('/api/v1/finance/charges', normalised(v))),
    });
    if (saved) await this.reload();
  }

  async stop(charge: RecurringCharge): Promise<void> {
    const saved = await this.form({
      title: 'charges.stopTitle',
      fields: [],
      save: () => firstValueFrom(this.http.post(`/api/v1/finance/charges/${charge.id}/stop`, {})),
    });
    if (saved) await this.reload();
  }

  private async reload(): Promise<void> {
    await this.charges.load();
    this.changed.emit();
  }
}
