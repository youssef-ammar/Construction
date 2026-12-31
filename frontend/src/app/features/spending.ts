import { Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { Grouping, Period, SpendGroup, SpendLine, bounds, group, total } from '../core/spending';
import { Fetched } from '../shared/data';
import { DateField } from '../shared/date-field';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { today } from './money';

const GROUPINGS: Grouping[] = ['supplier', 'project', 'category', 'work'];
const PERIODS: Period[] = ['all', 'month', 'lastMonth', 'year', 'custom'];
/** A group opens on its latest entries; a long history would freeze a phone. */
const SHOWN = 50;

/** Where the money goes: the same spending added up four ways. */
@Component({
  imports: [...UI, MoneyPipe, FormsModule, MatButtonToggleModule, DateField],
  template: `
    <app-page-header [heading]="'nav.spending' | translate" [subtitle]="'spending.hint' | translate" />
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    @if (data.data(); as d) {
      <mat-button-toggle-group class="mb-3 flex w-full" [value]="by()" (change)="by.set($event.value)" [attr.aria-label]="'nav.spending' | translate" hideSingleSelectionIndicator>
        @for (g of groupings; track g) { <mat-button-toggle class="flex-1" [value]="g">{{ 'spending.' + g | translate }}</mat-button-toggle> }
      </mat-button-toggle-group>
      <div class="mb-4 grid gap-3 sm:grid-cols-2">
        <mat-form-field><mat-label>{{ 'spending.period' | translate }}</mat-label>
          <mat-select [value]="period()" (valueChange)="period.set($event)">
            @for (p of periods; track p) { <mat-option [value]="p">{{ 'spending.' + p | translate }}</mat-option> }
          </mat-select></mat-form-field>
        <mat-form-field><mat-label>{{ 'spending.project' | translate }}</mat-label>
          <mat-select [value]="project()" (valueChange)="project.set($event)">
            <mat-option value="">{{ 'spending.allProjects' | translate }}</mat-option>
            @for (p of projects(); track p[0]) { <mat-option [value]="p[0]">{{ p[1] }}</mat-option> }
          </mat-select></mat-form-field>
        @if (period() === 'custom') {
          <app-date label="spending.from" [ngModel]="from()" (ngModelChange)="from.set($event ?? '')" />
          <app-date label="spending.to" [ngModel]="to()" (ngModelChange)="to.set($event ?? '')" />
        }
      </div>
      <mat-card appearance="outlined" class="mb-4 p-4">
        <div class="muted text-sm">{{ 'spending.total' | translate }}</div>
        <div class="text-2xl font-bold">{{ sum().toFixed(3) | money: d.currency }}</div>
      </mat-card>
      @if (groups().length) {
        <mat-card appearance="outlined">
          @for (g of groups(); track g.key) {
            <div class="border-b last:border-b-0">
              <button type="button" class="block w-full cursor-pointer border-0 bg-transparent px-4 py-3 text-start" style="color: inherit; font: inherit"
                [attr.aria-expanded]="open() === by() + g.key" (click)="toggle(g)">
                <span class="flex items-baseline justify-between gap-3">
                  <span class="min-w-0 font-medium">
                    @switch (by()) {
                      @case ('supplier') { {{ g.line.supplier ?? ('spending.noSupplier' | translate) }} }
                      @case ('project') { {{ g.line.project ?? ('overview.noProject' | translate) }} }
                      @case ('category') { {{ g.line.categoryName ?? ('expenseCategory.' + g.line.category | translate) }} }
                      @case ('work') { {{ g.line.work ?? ('spending.noWork' | translate) }}@if (g.line.work) { <span class="muted text-sm"> · {{ g.line.project }}</span> } }
                    }
                  </span>
                  <b class="whitespace-nowrap">{{ g.total.toFixed(3) | money: d.currency }}</b>
                </span>
                <span class="meter mt-2 block"><span class="block" [style.width.%]="share(g)"></span></span>
              </button>
              @if (open() === by() + g.key) {
                <ul class="m-0 list-none px-4 pb-3">
                  @for (l of g.lines.slice(0, shown); track $index) {
                    <li class="flex justify-between gap-3 py-1 text-sm">
                      <span class="min-w-0"><span dir="ltr">{{ l.date }}</span> · {{ l.categoryName ?? ('expenseCategory.' + l.category | translate) }}@if (l.supplier) { · {{ l.supplier }} }@if (l.project) { · {{ l.project }} }@if (l.work) { · {{ l.work }} }@if (l.note) { <span class="muted"> · {{ l.note }}</span> }</span>
                      <span class="whitespace-nowrap">{{ l.amount | money: d.currency }}</span>
                    </li>
                  }
                  @if (g.lines.length > shown) { <li class="muted text-sm">+ {{ g.lines.length - shown }}</li> }
                </ul>
              }
            </div>
          }
        </mat-card>
      } @else { <p class="muted">{{ 'spending.empty' | translate }}</p> }
    }`,
})
export class SpendingPage {
  readonly data = new Fetched<{ currency: string; lines: SpendLine[] }>(() => '/api/v1/finance/spending');
  readonly groupings = GROUPINGS;
  readonly periods = PERIODS;
  readonly shown = SHOWN;

  readonly by = signal<Grouping>('supplier');
  readonly period = signal<Period>('all');
  readonly project = signal('');
  readonly from = signal('');
  readonly to = signal('');
  readonly open = signal('');

  private readonly lines = computed(() => {
    const [first, last] = bounds(this.period(), today(), this.from(), this.to());
    const project = this.project();
    return (this.data.data()?.lines ?? []).filter((l) => (!first || l.date >= first) && (!last || l.date <= last) && (!project || l.projectId === project));
  });
  readonly projects = computed(() =>
    [...new Map((this.data.data()?.lines ?? []).filter((l) => l.projectId).map((l) => [l.projectId!, l.project!]))].sort((a, b) => a[1].localeCompare(b[1])),
  );
  readonly groups = computed(() => group(this.lines(), this.by()));
  readonly sum = computed(() => total(this.lines()));

  constructor() {
    void this.data.load();
  }

  /** How long the bar is, next to the largest. Nothing when amounts are hidden. */
  share(g: SpendGroup): number {
    const largest = this.groups()[0]?.total ?? 0;
    return largest > 0 ? Math.max(0, (g.total / largest) * 100) : 0;
  }

  toggle(g: SpendGroup): void {
    const key = this.by() + g.key;
    this.open.update((open) => (open === key ? '' : key));
  }
}
