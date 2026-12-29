import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, output } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { ExpenseCategories, ExpenseCategoryTotal } from '../core/operations';
import { Column, DataTable, Fetched, RowAction } from '../shared/data';
import { FormSpec, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { req } from './money';

/** The dialog that names a category, new or existing. Hands the saved one to `done`. */
export function categoryForm(http: HttpClient, current: { id: string; name: string } | null, done: (saved: { id: string; name: string }) => void = () => {}): FormSpec {
  return {
    title: current ? 'common.edit' : 'categories.add',
    fields: [{ name: 'name', label: 'categories.name', value: current?.name, validators: req, wide: true }],
    save: async (v) => done(await firstValueFrom(current
      ? http.patch<{ id: string; name: string }>(`/api/v1/expense-categories/${current.id}`, v)
      : http.post<{ id: string; name: string }>('/api/v1/expense-categories', v))),
  };
}

/** The company's own categories of expense and what was spent on each. */
@Component({
  selector: 'app-categories',
  imports: [...UI, DataTable],
  template: `
    <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="section m-0">{{ 'categories.title' | translate }}</h2>
        <p class="muted m-0 mt-1 text-sm">{{ 'categories.hint' | translate }}</p>
      </div>
      @if (can('expenses.create')) { <button mat-flat-button type="button" (click)="edit(null)"><mat-icon>add</mat-icon>{{ 'categories.add' | translate }}</button> }
    </div>
    <app-state [loading]="list.loading() && !list.data()" [error]="list.error()" (retry)="list.load()" />
    @if (list.data()) { <mat-card appearance="outlined"><app-table [rows]="rows()" [columns]="columns" [actions]="actions" /></mat-card> }`,
})
export class Categories implements OnInit {
  /** A name shown in the expenses may have changed. */
  readonly changed = output<void>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly formatted = new MoneyPipe(); // field initialiser, so injection works
  readonly list = new Fetched<ExpenseCategories>(() => '/api/v1/expense-categories');
  /** One that was put away stays as long as something was spent on it. */
  readonly rows = computed(() => (this.list.data()?.items ?? []).filter((c) => !c.archived || Number(c.total)));

  readonly columns: Column<ExpenseCategoryTotal>[] = [
    { label: 'categories.name', value: (c) => c.name },
    { label: 'categories.month', value: (c) => this.show(c.month) },
    { label: 'categories.total', value: (c) => this.show(c.total) },
  ];
  readonly actions: RowAction<ExpenseCategoryTotal>[] = [
    { icon: 'edit', label: 'common.edit', show: (c) => !c.archived && this.can('expenses.update'), run: (c) => void this.edit(c) },
    { icon: 'delete', label: 'categories.remove', show: (c) => !c.archived && this.can('expenses.delete'), run: (c) => void this.remove(c) },
  ];

  ngOnInit(): void {
    void this.list.load();
  }

  can(permission: string): boolean {
    return this.auth.can(permission);
  }

  async edit(category: ExpenseCategoryTotal | null): Promise<void> {
    if (await this.form(categoryForm(this.http, category))) await this.reload();
  }

  async remove(category: ExpenseCategoryTotal): Promise<void> {
    const saved = await this.form({
      title: 'categories.removeTitle', fields: [],
      save: () => firstValueFrom(this.http.delete(`/api/v1/expense-categories/${category.id}`)),
    });
    if (saved) await this.reload();
  }

  private show(value: string): string {
    return this.formatted.transform(value, this.list.data()?.currency ?? 'TND');
  }

  private async reload(): Promise<void> {
    await this.list.load();
    this.changed.emit();
  }
}
