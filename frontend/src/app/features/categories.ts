import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { CategoryFlow, ExpenseCategories, ExpenseCategoryTotal, Provider } from '../core/operations';
import { Fetched } from '../shared/data';
import { FormSpec, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { req } from './money';
import { ouvrierForm } from './ouvriers';

/** The dialog that names a category, new or existing. Hands the saved one to `done`. */
export function categoryForm(http: HttpClient, current: { id: string; name: string } | null, flow: CategoryFlow = 'EXPENSE', done: (saved: { id: string; name: string }) => void = () => {}): FormSpec {
  return {
    title: current ? 'common.edit' : 'categories.add',
    fields: [{ name: 'name', label: 'categories.name', value: current?.name, validators: req, wide: true }],
    save: async (v) => done(await firstValueFrom(current
      ? http.patch<{ id: string; name: string }>(`/api/v1/expense-categories/${current.id}`, v)
      : http.post<{ id: string; name: string }>('/api/v1/expense-categories', { ...v, flow }))),
  };
}

/** The dialog that adds a provider to a category. A name already on the list is reused by the server. */
export function providerForm(http: HttpClient, categoryId: string, done: (saved: { id: string; name: string }) => void = () => {}): FormSpec {
  return {
    title: 'categories.addProvider',
    fields: [
      { name: 'name', label: 'common.name', validators: req, wide: true },
      { name: 'phone', label: 'profile.phone' },
    ],
    save: async (v) => done(await firstValueFrom(http.post<{ id: string; name: string }>(`/api/v1/expense-categories/${categoryId}/suppliers`, v))),
  };
}

/** Every category of expense, what it adds up to, and who provides for it. */
@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-page-header [heading]="'categories.title' | translate" [subtitle]="'categories.hint' | translate">
      @if (can('create')) { <button mat-flat-button type="button" (click)="edit(null)"><mat-icon>add</mat-icon>{{ 'categories.add' | translate }}</button> }
    </app-page-header>
    <app-state [loading]="list.loading() && !list.data()" [error]="list.error()" (retry)="list.load()" />
    @if (list.data(); as d) {
        <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
        @for (c of of(d); track c.id) {
          <mat-card appearance="outlined" class="p-4">
            <div class="flex items-start justify-between gap-2">
              <div>
                <h3 class="m-0 font-semibold">{{ c.name }}</h3>
                <p class="muted m-0 text-sm">{{ 'categories.month' | translate }} {{ c.month | money: d.currency }} · {{ 'categories.total' | translate }} {{ c.total | money: d.currency }}</p>
              </div>
              <div class="flex">
                @if (can('update')) { <button mat-icon-button type="button" (click)="edit(c)" [attr.aria-label]="'common.edit' | translate"><mat-icon>edit</mat-icon></button> }
                @if (can('delete') && c.base !== 'LABOUR') { <button mat-icon-button type="button" (click)="remove(c)" [attr.aria-label]="'categories.remove' | translate"><mat-icon>delete</mat-icon></button> }
              </div>
            </div>
            <ul class="m-0 mt-3 list-none p-0">
              @for (p of c.suppliers; track p.id) {
                <li class="flex items-center justify-between gap-2 py-1">
                  <span class="min-w-0">
                    <a [routerLink]="[c.base === 'LABOUR' ? '/ouvriers' : '/suppliers', p.id]">{{ p.name }}</a>
                    @if (p.phone) { <span class="muted"> · <a [href]="'tel:' + p.phone" dir="ltr">{{ p.phone }}</a></span> }
                    <span class="muted block text-xs">{{ 'money.paid' | translate }} {{ paid(c, p) | money: d.currency }} · {{ 'money.toPay' | translate }} {{ p.outstanding | money: d.currency }}</span>
                  </span>
                  @if (c.base !== 'LABOUR' && can('delete')) { <button mat-icon-button type="button" (click)="removeProvider(c, p)" [attr.aria-label]="('categories.removeProvider' | translate) + ' ' + p.name"><mat-icon>close</mat-icon></button> }
                </li>
              }
            </ul>
            @if (c.base === 'LABOUR') {
              @if (auth.can('employees.manage_salary')) { <button mat-button type="button" (click)="addWorker()"><mat-icon>person_add</mat-icon>{{ 'ouvriers.add' | translate }}</button> }
            } @else if (can('create')) {
              <button mat-button type="button" (click)="addProvider(c)"><mat-icon>person_add</mat-icon>{{ 'categories.addProvider' | translate }}</button>
            }
          </mat-card>
        } @empty { <app-empty icon="category" /> }
      </div>
    }`,
})
export class CategoriesPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  readonly list = new Fetched<ExpenseCategories>(() => '/api/v1/expense-categories');

  constructor() {
    void this.list.load();
  }

  of(d: ExpenseCategories): ExpenseCategoryTotal[] {
    return d.items.filter((c) => c.flow === 'EXPENSE' && !c.archived);
  }

  can(action: string): boolean {
    return this.auth.can(`expenses.${action}`);
  }

  async edit(category: ExpenseCategoryTotal | null): Promise<void> {
    await this.open(categoryForm(this.http, category));
  }

  /** A worker's total is what was handed to him; a supplier's is what was bought. */
  paid(category: ExpenseCategoryTotal, p: Provider): string {
    return category.base === 'LABOUR' ? p.total : (Number(p.total) - Number(p.outstanding)).toFixed(3);
  }

  async addWorker(): Promise<void> {
    await this.open(ouvrierForm(this.http));
  }

  async addProvider(category: ExpenseCategoryTotal): Promise<void> {
    await this.open(providerForm(this.http, category.id));
  }

  async remove(category: ExpenseCategoryTotal): Promise<void> {
    await this.open({ title: 'categories.removeTitle', fields: [], save: () => firstValueFrom(this.http.delete(`/api/v1/expense-categories/${category.id}`)) });
  }

  async removeProvider(category: ExpenseCategoryTotal, provider: Provider): Promise<void> {
    await this.open({ title: 'categories.removeProviderTitle', fields: [], save: () => firstValueFrom(this.http.delete(`/api/v1/expense-categories/${category.id}/suppliers/${provider.id}`)) });
  }

  private async open(spec: FormSpec): Promise<void> {
    if (await this.form(spec)) await this.list.load();
  }
}
