import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { NotifyService } from '../core/notify.service';
import { Pointage, PointageRow } from '../core/operations';
import { Fetched } from '../shared/data';
import { UI } from '../shared/material';
import { decimal } from './money';

/** One date, one project: tap a day or half a day for each worker, then save. */
@Component({
  imports: [...UI, RouterLink],
  template: `
    <app-page-header [heading]="'nav.pointage' | translate" [subtitle]="'pointage.hint' | translate">
      @if (auth.can('employees.manage_salary')) { <a mat-button routerLink="/ouvriers"><mat-icon>engineering</mat-icon>{{ 'nav.ouvriers' | translate }}</a> }
    </app-page-header>
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="load()" />
    @if (data.data(); as d) {
      <div class="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label class="grid">{{ 'common.date' | translate }}<input class="rounded border p-3" type="date" [value]="d.date" (change)="choose($any($event.target).value, d.projectId)" /></label>
        <label class="grid">{{ 'common.project' | translate }}
          <select class="rounded border p-3" (change)="choose(d.date, $any($event.target).value)">
            @for (p of d.projects; track p.id) { <option [value]="p.id" [selected]="p.id === d.projectId">{{ p.name }}</option> }
          </select>
        </label>
      </div>
      <mat-card appearance="outlined">
        @for (r of d.rows; track r.employeeId) {
          <div class="border-b px-4 py-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span><b>{{ r.name }}</b><span class="muted block text-xs">{{ r.position }}@if (r.elsewhere) { · {{ 'pointage.elsewhere' | translate: { n: r.elsewhere } }} }</span></span>
              <div class="chips" role="group" [attr.aria-label]="r.name">
                @for (c of choices; track c.days) {
                  <button type="button" [class.on]="value(r).days === c.days" [attr.aria-pressed]="value(r).days === c.days" (click)="set(r, { days: c.days })">{{ c.label | translate }}</button>
                }
              </div>
            </div>
            @if (value(r).days) {
              <label class="mt-2 flex items-center justify-between gap-2 text-sm">{{ 'pointage.overtime' | translate }}
                <input class="w-32 rounded border p-2 text-end" inputmode="decimal" [value]="value(r).overtimeAmount" (input)="set(r, { overtimeAmount: $any($event.target).value })" />
              </label>
            }
          </div>
        } @empty { <app-empty icon="engineering" /> }
      </mat-card>
      <button mat-flat-button type="button" class="mt-4 w-full" [disabled]="busy() || !changed()" (click)="save(d)">{{ 'common.save' | translate }}</button>
    }`,
})
export class PointagePage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  readonly choices = [{ days: 0, label: 'pointage.none' }, { days: 0.5, label: 'pointage.half' }, { days: 1, label: 'pointage.full' }];
  private readonly query = signal('');
  readonly busy = signal(false);
  /** Only what was touched is sent. */
  private readonly edits = signal<Record<string, { days: number; overtimeAmount: string }>>({});
  readonly data = new Fetched<Pointage>(() => `/api/v1/pointage${this.query()}`);

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.edits.set({});
    await this.data.load();
  }

  choose(date: string, projectId: string): void {
    this.query.set(`?date=${date}&projectId=${projectId}`);
    void this.load();
  }

  value(r: PointageRow): { days: number; overtimeAmount: string } {
    return this.edits()[r.employeeId] ?? r;
  }

  set(r: PointageRow, part: Partial<{ days: number; overtimeAmount: string }>): void {
    const { days, overtimeAmount } = { ...this.value(r), ...part };
    this.edits.update((all) => ({ ...all, [r.employeeId]: { days, overtimeAmount } }));
  }

  changed(): boolean {
    return !!Object.keys(this.edits()).length;
  }

  async save(d: Pointage): Promise<void> {
    this.busy.set(true);
    const entries = Object.entries(this.edits()).map(([employeeId, e]) => ({ employeeId, days: e.days, overtimeAmount: e.days && e.overtimeAmount.trim() ? decimal(e.overtimeAmount) : undefined }));
    try {
      await firstValueFrom(this.http.put('/api/v1/pointage', { date: d.date, projectId: d.projectId, entries }));
      this.notify.success('common.saved');
      this.query.set(`?date=${d.date}&projectId=${d.projectId}`);
      await this.load();
    } catch (error) {
      this.notify.error(error);
    } finally {
      this.busy.set(false);
    }
  }
}
