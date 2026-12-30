import { DateField } from '../shared/date-field';
import { HttpClient } from '@angular/common/http';
import { Component, OnInit, inject, input, signal } from '@angular/core';
import { Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Fiche, Ouvriers } from '../core/operations';
import { Fetched } from '../shared/data';
import { FormSpec, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { amount, methodField, normalised, req, today } from './money';

/** A worker is added once, with the price of a day; projects come later, at the pointage. */
export function ouvrierForm(http: HttpClient, done: (saved: { id: string; name: string }) => void = () => {}): FormSpec {
  return {
    title: 'ouvriers.add',
    fields: [
      { name: 'firstName', label: 'ouvriers.firstName', validators: req },
      { name: 'lastName', label: 'ouvriers.lastName', validators: req },
      { name: 'position', label: 'ouvriers.job' },
      { name: 'phone', label: 'profile.phone' },
      { name: 'dailyRate', label: 'ouvriers.dayPrice', validators: amount, wide: true },
    ],
    save: async (v) => done(await firstValueFrom(http.post<{ id: string; name: string }>('/api/v1/ouvriers', normalised(v)))),
  };
}

@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-page-header [heading]="'nav.ouvriers' | translate" [subtitle]="'ouvriers.hint' | translate">
      <button mat-flat-button type="button" (click)="add()"><mat-icon>person_add</mat-icon>{{ 'ouvriers.add' | translate }}</button>
    </app-page-header>
    <app-state [loading]="list.loading() && !list.data()" [error]="list.error()" (retry)="list.load()" />
    @if (list.data(); as d) {
      <mat-card appearance="outlined">
        @for (w of d.items; track w.id) {
          <a class="flex items-center justify-between gap-3 px-4 py-3" [routerLink]="['/ouvriers', w.id]">
            <span class="min-w-0"><b>{{ w.name }}</b><span class="muted block text-xs">{{ w.position }} · {{ w.dailyRate | money: d.currency }} / {{ 'ouvriers.day' | translate }}</span></span>
            <span class="text-end"><span class="muted block text-xs">{{ 'ouvriers.rest' | translate }}</span><b>{{ w.owed | money: d.currency }}</b></span>
          </a>
        } @empty { <app-empty icon="engineering" /> }
      </mat-card>
    }`,
})
export class OuvriersPage {
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  readonly list = new Fetched<Ouvriers>(() => '/api/v1/ouvriers');

  constructor() {
    void this.list.load();
  }

  async add(): Promise<void> {
    if (await this.form(ouvrierForm(this.http))) await this.list.load();
  }
}

/** The yellow card: one month, a line per day, what was worked and what was advanced. */
@Component({
  imports: [DateField, ...UI, RouterLink, MoneyPipe],
  template: `
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    @if (data.data(); as f) {
      <app-page-header [heading]="f.name" [eyebrow]="f.position ?? undefined" [subtitle]="(f.dailyRate | money: f.currency) + ' / ' + ('ouvriers.day' | translate)">
        <a mat-button routerLink="/ouvriers"><mat-icon class="flip">arrow_back</mat-icon>{{ 'nav.ouvriers' | translate }}</a>
        <a mat-button [routerLink]="['/payroll', f.id]">{{ 'ouvriers.history' | translate }}</a>
      </app-page-header>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <app-date class="w-56" label="ouvriers.month" [month]="true" [clearable]="false" [value]="f.month" (valueChange)="choose($event)" />
        <button mat-flat-button type="button" (click)="advance()"><mat-icon>payments</mat-icon>{{ 'ouvriers.addAdvance' | translate }}</button>
        <button mat-stroked-button type="button" (click)="bonus()"><mat-icon>star</mat-icon>{{ 'ouvriers.addBonus' | translate }}</button>
      </div>
      <mat-card appearance="outlined" class="p-2">
        <div class="grid grid-cols-2 gap-x-3">
          @for (half of halves(f); track $index) {
            <table class="w-full self-start text-sm">
              <thead><tr><th scope="col" class="text-start">{{ 'common.date' | translate }}</th><th scope="col">{{ 'ouvriers.day' | translate }}</th><th scope="col" class="text-end">{{ 'ouvriers.advance' | translate }}</th></tr></thead>
              <tbody>
                @for (d of half; track d.day) {
                  <tr class="border-t"><td>{{ d.day }}</td><td class="text-center font-semibold">{{ d.worked || '' }}</td><td class="text-end">{{ +d.acompte ? (+d.acompte) : '' }}</td></tr>
                }
              </tbody>
            </table>
          }
        </div>
      </mat-card>
      <mat-card appearance="outlined" class="mt-4 p-4">
        <dl class="m-0">
          <div class="flex justify-between"><dt>{{ 'ouvriers.daysWorked' | translate }}</dt><dd class="m-0 font-semibold">{{ f.totals.worked }}</dd></div>
          <div class="flex justify-between"><dt>{{ 'ouvriers.wages' | translate }}</dt><dd class="m-0">{{ f.totals.wages | money: f.currency }}</dd></div>
          <div class="flex justify-between"><dt>{{ 'ouvriers.overtime' | translate }}</dt><dd class="m-0">{{ f.totals.overtime | money: f.currency }}</dd></div>
          <div class="flex justify-between"><dt>{{ 'ouvriers.bonus' | translate }}</dt><dd class="m-0">{{ f.totals.bonus | money: f.currency }}</dd></div>
          <div class="flex justify-between"><dt>{{ 'ouvriers.advance' | translate }}</dt><dd class="m-0">− {{ f.totals.acompte | money: f.currency }}</dd></div>
          <div class="mt-2 flex justify-between border-t pt-2 text-lg"><dt><b>{{ 'ouvriers.rest' | translate }}</b></dt><dd class="m-0"><b>{{ f.totals.rest | money: f.currency }}</b></dd></div>
          <div class="muted flex justify-between text-sm"><dt>{{ 'ouvriers.balance' | translate }}</dt><dd class="m-0">{{ f.balance | money: f.currency }}</dd></div>
        </dl>
        @if (f.unpricedDays) { <p class="error-text">{{ 'ouvriers.unpriced' | translate }}</p> }
        @for (b of f.bonuses; track b.id) {
          <div class="flex items-center justify-between text-sm">
            <span>{{ b.date }} · {{ b.amount | money: f.currency }}@if (b.note) { · {{ b.note }} }</span>
            <button mat-icon-button type="button" (click)="cancelBonus(b.id)" [attr.aria-label]="'money.cancelEntry' | translate"><mat-icon>close</mat-icon></button>
          </div>
        }
      </mat-card>
    }`,
})
export class FichePage implements OnInit {
  readonly employeeId = input.required<string>();
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly month = signal('');
  readonly data = new Fetched<Fiche>(() => `/api/v1/ouvriers/${this.employeeId()}/fiche${this.month() ? `?month=${this.month()}` : ''}`);

  ngOnInit(): void {
    void this.data.load();
  }

  halves(f: Fiche): Fiche['days'][] {
    return [f.days.slice(0, 16), f.days.slice(16)];
  }

  choose(month: string): void {
    this.month.set(month);
    void this.data.load();
  }

  async advance(): Promise<void> {
    await this.open({
      title: 'ouvriers.addAdvance',
      fields: [
        { name: 'amount', label: 'money.amount', validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        methodField(),
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => firstValueFrom(this.http.post(`/api/v1/payroll/${this.employeeId()}/payments`, normalised(v))),
    });
  }

  async bonus(): Promise<void> {
    await this.open({
      title: 'ouvriers.addBonus',
      fields: [
        { name: 'amount', label: 'money.amount', validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => firstValueFrom(this.http.post(`/api/v1/ouvriers/${this.employeeId()}/bonuses`, normalised(v))),
    });
  }

  async cancelBonus(id: string): Promise<void> {
    await this.open({
      title: 'money.cancelEntry',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: [...req, Validators.minLength(2)], wide: true }],
      save: (v) => firstValueFrom(this.http.post(`/api/v1/ouvriers/${this.employeeId()}/bonuses/${id}/cancel`, v)),
    });
  }

  private async open(spec: FormSpec): Promise<void> {
    if (await this.form(spec)) await this.data.load();
  }
}
