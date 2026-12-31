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
import { ouvrierForm } from './ouvriers';
import { amount, methodField, normalised, req, today } from './money';

interface Target { id: string; name: string; works: { id: string; name: string }[] }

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
      @if (auth.can('payments.view') && auth.opens('statistics')) { <a mat-button routerLink="/statistics"><mat-icon>bar_chart</mat-icon>{{ 'nav.statistics' | translate }}</a> }
      @if (auth.opens('categories')) { <a mat-button routerLink="/categories"><mat-icon>category</mat-icon>{{ 'categories.title' | translate }}</a> }
    </div>
    <app-state [loading]="recent.loading() && !recent.data()" [error]="recent.error()" (retry)="recent.load()" />
    @if (recent.data(); as r) {
      <mat-card appearance="outlined">
        @for (e of r.items; track e.id) {
          <div class="flex items-center justify-between gap-3 px-4 py-3">
            <div class="min-w-0">
              <div class="font-medium">{{ e.category || (e.flow === 'EXPENSE' ? ('quick.expense' | translate) : ('quick.revenue' | translate)) }}@if (e.who) { · {{ e.who }} }</div>
              <div class="muted text-xs">{{ e.date }}@if (e.project) { · {{ e.project }} }@if (e.work) { · {{ e.work }} }</div>
            </div>
            <b dir="ltr" [class.error-text]="e.flow === 'EXPENSE'">{{ e.flow === 'EXPENSE' ? '−' : '+' }} {{ e.amount | money: e.currency }}</b>
          </div>
        } @empty { <app-empty icon="receipt_long" /> }
      </mat-card>
    }`,
})
export class QuickPage {
  readonly auth = inject(AuthService);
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
    return (this.categories.data()?.items ?? []).filter((c) => c.flow === 'EXPENSE' && !c.archived && (c.base !== 'LABOUR' || this.auth.can('employees.manage_salary')));
  }

  async pick(flow: CategoryFlow): Promise<void> {
    this.choosing.set(flow === 'EXPENSE');
    if (flow === 'REVENUE') await this.add(null);
  }

  async newCategory(): Promise<void> {
    if (await this.form(categoryForm(this.http, null))) await this.categories.load();
  }

  async expense(category: ExpenseCategoryTotal): Promise<void> {
    if (category.base === 'LABOUR') await this.advance(category);
    else await this.add(category);
  }

  /** Money given to a worker is an advance on his card. */
  private async advance(category: ExpenseCategoryTotal): Promise<void> {
    const saved = await this.form({
      title: category.name,
      fields: [
        {
          name: 'employeeId', label: 'ouvriers.one', type: 'select', value: '', validators: req, wide: true,
          options: category.suppliers.map((p) => ({ value: p.id, label: p.name })),
          add: {
            label: 'ouvriers.add',
            run: async () => {
              let added: { value: string; label: string } | null = null;
              await this.form(ouvrierForm(this.http, (w) => (added = { value: w.id, label: w.name })));
              return added;
            },
          },
        },
        { name: 'amount', label: 'ouvriers.advance', validators: amount },
        { name: 'date', label: 'common.date', type: 'date', value: today(), validators: req },
        methodField(),
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => {
        const { employeeId, ...rest } = normalised(v) as Record<string, unknown>;
        return firstValueFrom(this.http.post(`/api/v1/payroll/${String(employeeId)}/payments`, rest));
      },
    });
    if (saved) {
      this.choosing.set(false);
      await Promise.all([this.categories.load(), this.recent.load()]);
    }
  }

  /** The short form: of an expense in a category, or of a revenue, which has none. */
  private async add(category: ExpenseCategoryTotal | null): Promise<void> {
    let projects: Target[] = [];
    try {
      projects = (await firstValueFrom(this.http.get<{ projects: Target[] }>('/api/v1/finance/targets'))).projects;
    } catch (error) {
      this.notify.error(error);
      return;
    }
    const worksOf = (id: unknown) => projects.find((p) => p.id === id)?.works ?? [];
    const none = { value: '', labelKey: 'common.none' };
    const traite = (v: Record<string, unknown>) => v['method'] === 'TRAITE';
    const provider = (category: ExpenseCategoryTotal): Field => ({
      name: 'supplierId', label: 'categories.provider', type: 'select', value: '', wide: true,
      options: [none, ...category.suppliers.map((p) => ({ value: p.id, label: p.name }))],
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
        methodField(),
        { name: 'dueDate', label: 'quick.traiteDue', type: 'date', showIf: traite },
        ...(category ? [{ name: 'paidNow', label: 'money.paidNow', type: 'select' as const, value: 'FULL', showIf: (v: Record<string, unknown>) => !traite(v), options: [{ value: 'FULL', labelKey: 'money.paidFull' }, { value: 'NONE', labelKey: 'money.paidNone' }] }] : []),
        ...(projects.length ? [
          { name: 'projectId', label: 'common.project', type: 'select' as const, value: '', options: [none, ...projects.map((p) => ({ value: p.id, label: p.name }))] },
          { name: 'workItemId', label: 'quick.work', type: 'select' as const, value: '', showIf: (v: Record<string, unknown>) => !!worksOf(v['projectId']).length,
            optionsFor: (v: Record<string, unknown>) => [none, ...worksOf(v['projectId']).map((w) => ({ value: w.id, label: w.name }))] },
        ] : []),
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => {
        const { projectId, paidNow, workItemId, dueDate, ...rest } = normalised(v) as Record<string, unknown>;
        // A work chosen before the project was changed does not follow it.
        if (worksOf(projectId).some((w) => w.id === workItemId)) rest['workItemId'] = workItemId;
        if (rest['method'] === 'TRAITE') rest['dueDate'] = dueDate;
        const url = projectId ? `/api/v1/projects/${String(projectId)}` : '/api/v1/finance';
        return firstValueFrom(category
          ? this.http.post(`${url}/expenses`, { ...rest, category: category.base, customCategoryId: category.id, paidAmount: paidNow === 'FULL' && rest['method'] !== 'TRAITE' ? rest['amount'] : undefined })
          : this.http.post(`${url}/payments`, rest));
      },
    });
    if (saved) {
      this.choosing.set(false);
      await Promise.all([this.categories.load(), this.recent.load()]);
    }
  }
}
