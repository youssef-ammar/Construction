import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { MaterialCosts } from '../core/operations';
import { Fetched } from '../shared/data';
import { NotifyService } from '../core/notify.service';
import { Field, formOpener } from '../shared/form-dialog';
import { supplierField } from '../shared/supplier-picker';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { dates } from './payroll';

const req = [Validators.required];

@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-page-header [heading]="'nav.materials' | translate" [subtitle]="'materialCosts.subtitle' | translate">
      @if (data.data()?.projects?.length) { <button mat-flat-button type="button" (click)="add()"><mat-icon>add_shopping_cart</mat-icon>{{ 'materialCosts.add' | translate }}</button> }
    </app-page-header>
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    @if (data.data(); as m) {
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div class="tile"><span class="icon-tile"><mat-icon>inventory_2</mat-icon></span><span class="muted">{{ 'materialCosts.total' | translate }}</span><b>{{ m.total | money: m.currency }}</b></div>
        <div class="tile" data-status="PENDING"><span class="icon-tile"><mat-icon>calendar_month</mat-icon></span><span class="muted">{{ 'materialCosts.month' | translate }}</span><b>{{ m.thisMonth | money: m.currency }}</b></div>
      </div>
      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'materialCosts.byProject' | translate }}</h2>
          @for (p of m.byProject; track p.id) {
            <div class="bar-row"><div><a [routerLink]="['/projects', p.id, 'money']">{{ p.name }}</a><b>{{ p.total | money: m.currency }}</b></div><div class="meter"><span [style.width.%]="share(p.total, m.byProject[0].total)"></span></div></div>
          } @empty { <app-empty icon="apartment" /> }
        </mat-card>
        <mat-card appearance="outlined" class="p-5">
          <h2 class="section">{{ 'materialCosts.bySupplier' | translate }}</h2>
          @for (s of m.bySupplier; track $index) {
            <div class="bar-row"><div><span>{{ s.supplier ?? '—' }}</span><b>{{ s.total | money: m.currency }}</b></div><div class="meter"><span [style.width.%]="share(s.total, m.bySupplier[0].total)"></span></div></div>
          } @empty { <app-empty icon="local_shipping" /> }
        </mat-card>
      </div>
      <mat-card appearance="outlined" class="mt-4">
        <h2 class="section px-4 pt-4">{{ 'materialCosts.purchases' | translate }}</h2>
        <div class="table-scroll">
          <table class="data">
            <thead><tr>@for (h of ['common.date', 'money.amount', 'money.payee', 'common.project', 'common.note']; track h) { <th scope="col">{{ h | translate }}</th> }</tr></thead>
            <tbody>
              @for (i of m.items; track i.id) {
                <tr><td>{{ format.day(i.date) }}</td><td class="font-semibold">{{ i.amount | money: m.currency }}</td><td>{{ i.supplier ?? '—' }}</td>
                  <td><a [routerLink]="['/projects', i.projectId, 'money']">{{ i.project }}</a></td><td>{{ i.note }}</td></tr>
              }
            </tbody>
          </table>
        </div>
        @if (!m.items.length) { <app-empty icon="receipt_long" /> }
      </mat-card>
    }`,
})
export class MaterialsPage {
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly supplier = supplierField();
  private readonly notify = inject(NotifyService);
  readonly format = dates();
  readonly data = new Fetched<MaterialCosts>(() => '/api/v1/material-costs');

  constructor() {
    void this.data.load();
  }

  /** For the bar length only. */
  share = (value: string, largest: string) => (Number(value) / Number(largest)) * 100;

  async add(): Promise<void> {
    const projects = this.data.data()!.projects;
    let who: Field;
    try {
      who = await this.supplier('MATERIALS');
    } catch (error) {
      this.notify.error(error);
      return;
    }
    const saved = await this.form({
      title: 'materialCosts.add',
      fields: [
        { name: 'projectId', label: 'common.project', type: 'select', value: projects[0]?.id, validators: req, wide: true, options: projects.map((p) => ({ value: p.id, label: p.name })) },
        { name: 'amount', label: 'money.amount', validators: [...req, Validators.pattern(/^\s*\d{1,15}([.,]\d{1,3})?\s*$/)] },
        { name: 'date', label: 'common.date', type: 'date', value: new Intl.DateTimeFormat('en-CA').format(new Date()), validators: req },
        who,
        { name: 'note', label: 'materialCosts.what', wide: true },
      ],
      save: ({ projectId, ...v }) =>
        firstValueFrom(this.http.post(`/api/v1/projects/${String(projectId)}/expenses`, { ...v, amount: String(v['amount']).trim().replace(',', '.'), category: 'MATERIALS' })),
    });
    if (saved) await this.data.load();
  }
}
