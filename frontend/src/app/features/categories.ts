import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { CategoryFlow, ExpenseCategories, ExpenseCategoryTotal, Provider } from '../core/operations';
import { Fetched } from '../shared/data';
import { FormSpec, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { req } from './money';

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

/** Every category of money out and in, what it adds up to, and who provides for it. */
@Component({
  imports: [...UI, MoneyPipe],
  template: `
    <app-page-header [heading]="'categories.title' | translate" [subtitle]="'categories.hint' | translate" />
    <app-state [loading]="list.loading() && !list.data()" [error]="list.error()" (retry)="list.load()" />
    @if (list.data(); as d) {
      @for (flow of flows; track flow) {
        <div class="mb-3 mt-6 flex flex-wrap items-center justify-between gap-2">
          <h2 class="section m-0">{{ 'categories.' + flow | translate }}</h2>
          @if (can('create')) { <button mat-flat-button type="button" (click)="edit(null, flow)"><mat-icon>add</mat-icon>{{ 'categories.add' | translate }}</button> }
        </div>
        <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
          @for (c of of(d, flow); track c.id) {
            <mat-card appearance="outlined" class="p-4">
              <div class="flex items-start justify-between gap-2">
                <div>
                  <h3 class="m-0 font-semibold">{{ c.name }}</h3>
                  <p class="muted m-0 text-sm">{{ 'categories.month' | translate }} {{ c.month | money: d.currency }} · {{ 'categories.total' | translate }} {{ c.total | money: d.currency }}</p>
                </div>
                <div class="flex">
                  @if (can('update')) { <button mat-icon-button type="button" (click)="edit(c, flow)" [attr.aria-label]="'common.edit' | translate"><mat-icon>edit</mat-icon></button> }
                  @if (can('delete')) { <button mat-icon-button type="button" (click)="remove(c)" [attr.aria-label]="'categories.remove' | translate"><mat-icon>delete</mat-icon></button> }
                </div>
              </div>
              @if (flow === 'EXPENSE') {
                <div class="muted mt-3 text-sm">{{ 'categories.providers' | translate }}</div>
                <ul class="m-0 list-none p-0">
                  @for (p of c.suppliers; track p.id) {
                    <li class="flex items-center justify-between gap-2">
                      <span>{{ p.name }}@if (p.phone) { <span class="muted"> · <a [href]="'tel:' + p.phone" dir="ltr">{{ p.phone }}</a></span> }</span>
                      @if (can('delete')) { <button mat-icon-button type="button" (click)="removeProvider(c, p)" [attr.aria-label]="('categories.removeProvider' | translate) + ' ' + p.name"><mat-icon>close</mat-icon></button> }
                    </li>
                  }
                </ul>
                @if (can('create')) { <button mat-button type="button" (click)="addProvider(c)"><mat-icon>person_add</mat-icon>{{ 'categories.addProvider' | translate }}</button> }
              }
            </mat-card>
          } @empty { <app-empty icon="category" /> }
        </div>
      }
    }`,
})
export class CategoriesPage {
  readonly flows: CategoryFlow[] = ['EXPENSE', 'REVENUE'];
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  readonly list = new Fetched<ExpenseCategories>(() => '/api/v1/expense-categories');

  constructor() {
    void this.list.load();
  }

  of(d: ExpenseCategories, flow: CategoryFlow): ExpenseCategoryTotal[] {
    return d.items.filter((c) => c.flow === flow && !c.archived);
  }

  can(action: string): boolean {
    return this.auth.can(`expenses.${action}`);
  }

  async edit(category: ExpenseCategoryTotal | null, flow: CategoryFlow): Promise<void> {
    await this.open(categoryForm(this.http, category, flow));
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
