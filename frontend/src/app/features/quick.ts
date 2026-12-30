import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { NotifyService } from '../core/notify.service';
import { CategoryFlow, ExpenseCategories, ExpenseCategoryTotal, RecentEntry } from '../core/operations';
import { Fetched } from '../shared/data';
import { Field, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { categoryForm, providerForm } from './categories';
import { amount, methodField, normalised, req, today } from './money';

/** Two buttons: money out, which asks for a category first, and money in, which goes straight to the form. */
@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-page-header [heading]="'quick.title' | translate" [subtitle]="'quick.hint' | translate" />
    <div class="grid grid-cols-2 gap-4">
      @for (b of buttons(); track b.flow) {
        <button type="button" class="tile cursor-pointer items-center py-8 text-center" [attr.aria-expanded]="b.flow === 'EXPENSE' ? choosing() : null" (click)="pick(b.flow)">
          <span class="text-5xl font-bold leading-none" aria-hidden="true" [style.color]="b.flow === 'EXPENSE' ? 'var(--ui-bad)' : 'var(--ui-ok)'">{{ b.sign }}</span>
          <b>{{ b.label | translate }}</b>
        </button>
      }
    </div>

    @if (choosing()) {
      <h2 class="section mt-4">{{ 'quick.choose' | translate }}</h2>
      <app-state [loading]="categories.loading() && !categories.data()" [error]="categories.error()" (retry)="categories.load()" />
      @if (categories.data()) {
        <div class="chips">
          @for (c of choices(); track c.id) { <button type="button" (click)="expense(c)">{{ c.name }}</button> }
          <button type="button" (click)="newCategory()">+ {{ 'categories.add' | translate }}</button>
        </div>
      }
    }

    <div class="mb-3 mt-8 flex flex-wrap items-center justify-between gap-2">
      <h2 class="section m-0">{{ 'quick.recent' | translate }}</h2>
      <a mat-button routerLink="/categories"><mat-icon>category</mat-icon>{{ 'categories.title' | translate }}</a>
    </div>
    <app-state [loading]="recent.loading() && !recent.data()" [error]="recent.error()" (retry)="recent.load()" />
    @if (recent.data(); as r) {
      <mat-card appearance="outlined">
        @for (e of r.items; track e.id) {
          <div class="flex items-center justify-between gap-3 px-4 py-3">
            <div class="min-w-0">
              <div class="font-medium">{{ e.category || (e.flow === 'EXPENSE' ? ('quick.expense' | translate) : ('quick.revenue' | translate)) }}@if (e.who) { · {{ e.who }} }</div>
              <div class="muted text-xs">{{ e.date }}@if (e.project) { · {{ e.project }} }</div>
            </div>
            <b dir="ltr" [class.error-text]="e.flow === 'EXPENSE'">{{ e.flow === 'EXPENSE' ? '−' : '+' }} {{ e.amount | money: e.currency }}</b>
          </div>
        } @empty { <app-empty icon="receipt_long" /> }
      </mat-card>
    }`,
})
export class QuickPage {
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly notify = inject(NotifyService);
  readonly choosing = signal(false);
  readonly categories = new Fetched<ExpenseCategories>(() => '/api/v1/expense-categories');
  readonly recent = new Fetched<{ items: RecentEntry[] }>(() => '/api/v1/finance/recent');

  constructor() {
    void this.categories.load();
    void this.recent.load();
  }

  buttons(): { flow: CategoryFlow; sign: string; label: string }[] {
    return [
      { flow: 'EXPENSE' as const, sign: '−', label: 'quick.expense' },
      ...(this.auth.can('payments.create') ? [{ flow: 'REVENUE' as const, sign: '+', label: 'quick.revenue' }] : []),
    ];
  }

  choices(): ExpenseCategoryTotal[] {
    return (this.categories.data()?.items ?? []).filter((c) => c.flow === 'EXPENSE' && !c.archived);
  }

  async pick(flow: CategoryFlow): Promise<void> {
    this.choosing.set(flow === 'EXPENSE');
    if (flow === 'REVENUE') await this.add(null);
  }

  async newCategory(): Promise<void> {
    if (await this.form(categoryForm(this.http, null))) await this.categories.load();
  }

  async expense(category: ExpenseCategoryTotal): Promise<void> {
    await this.add(category);
  }

  /** The short form: of an expense in a category, or of a revenue, which has none. */
  private async add(category: ExpenseCategoryTotal | null): Promise<void> {
    let projects: { id: string; name: string }[] = [];
    try {
      if (this.auth.me()?.permissions.any.includes('projects.view')) {
        projects = (await firstValueFrom(this.http.get<{ items: { id: string; name: string }[] }>('/api/v1/projects?pageSize=100'))).items;
      }
    } catch (error) {
      this.notify.error(error);
      return;
    }
    const provider = (category: ExpenseCategoryTotal): Field => ({
      name: 'supplierId', label: 'categories.provider', type: 'select', value: '', wide: true,
      options: [{ value: '', labelKey: 'common.none' }, ...category.suppliers.map((p) => ({ value: p.id, label: p.name }))],
      add: {
        label: 'categories.addProvider',
        run: async () => {
          let added: { value: string; label: string } | null = null;
          await this.form(providerForm(this.http, category.id, (p) => (added = { value: p.id, label: p.name })));
          return added;
        },
      },
    });
    const saved = await this.form({
      title: category?.name ?? 'quick.revenue',
      fields: [
        { name: 'amount', label: 'money.amount', validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        ...(category ? [provider(category)] : [{ name: 'party', label: 'quick.from', wide: true }]),
        ...(category ? [{ name: 'paidNow', label: 'money.paidNow', type: 'select' as const, value: 'FULL', options: [{ value: 'FULL', labelKey: 'money.paidFull' }, { value: 'NONE', labelKey: 'money.paidNone' }] }] : []),
        methodField(),
        ...(projects.length ? [{ name: 'projectId', label: 'common.project', type: 'select' as const, value: '', options: [{ value: '', labelKey: 'common.none' }, ...projects.map((p) => ({ value: p.id, label: p.name }))] }] : []),
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => {
        const { projectId, paidNow, ...rest } = normalised(v) as Record<string, unknown>;
        const url = projectId ? `/api/v1/projects/${String(projectId)}` : '/api/v1/finance';
        return firstValueFrom(category
          ? this.http.post(`${url}/expenses`, { ...rest, category: category.base, customCategoryId: category.id, paidAmount: paidNow === 'FULL' ? rest['amount'] : undefined })
          : this.http.post(`${url}/payments`, rest));
      },
    });
    if (saved) {
      this.choosing.set(false);
      await Promise.all([this.categories.load(), this.recent.load()]);
    }
  }
}
