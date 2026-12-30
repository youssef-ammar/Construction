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

/** One date, one project: pick who is there from all the workers, then save. */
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
      <h2 class="section">{{ 'pointage.present' | translate }} ({{ present(d).length }})</h2>
      <mat-card appearance="outlined">
        @for (r of present(d); track r.employeeId) {
          <div class="px-4 py-3">
            <div class="flex items-center justify-between gap-2">
              <span><b>{{ r.name }}</b><span class="muted block text-xs">{{ r.position }}</span></span>
              <button mat-icon-button type="button" (click)="set(r, { days: 0 })" [attr.aria-label]="('pointage.remove' | translate) + ' ' + r.name"><mat-icon>close</mat-icon></button>
            </div>
            <div class="chips" role="group" [attr.aria-label]="r.name">
              @for (c of choices; track c.days) {
                <button type="button" [class.on]="value(r).days === c.days" [attr.aria-pressed]="value(r).days === c.days" [disabled]="r.elsewhere + c.days > 1" (click)="set(r, { days: c.days })">{{ c.label | translate }}</button>
              }
            </div>
            <label class="mt-2 flex items-center justify-between gap-2 text-sm">{{ 'pointage.overtime' | translate }}
              <input class="w-32 rounded border p-2 text-end" inputmode="decimal" [value]="value(r).overtimeAmount" (input)="set(r, { overtimeAmount: $any($event.target).value })" />
            </label>
          </div>
        } @empty { <p class="muted px-4 py-3">{{ 'pointage.nobody' | translate }}</p> }
      </mat-card>
      <button mat-flat-button type="button" class="mt-4 w-full" [disabled]="busy() || !changed()" (click)="save(d)">{{ 'common.save' | translate }}</button>

      <h2 class="section mt-4">{{ 'pointage.pick' | translate }}</h2>
      <label class="mb-2 block"><span class="sr-only">{{ 'common.search' | translate }}</span>
        <input class="w-full rounded border p-3" type="search" [placeholder]="'common.search' | translate" [value]="search()" (input)="search.set($any($event.target).value)" />
      </label>
      <mat-card appearance="outlined">
        @for (r of others(d); track r.employeeId) {
          <button type="button" class="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-start disabled:cursor-default disabled:opacity-60" [disabled]="r.elsewhere >= 1" (click)="add(r)">
            <span><b>{{ r.name }}</b><span class="muted block text-xs">{{ r.position }}@if (r.elsewhereProjects) { · {{ 'pointage.elsewhere' | translate: { n: r.elsewhere, project: r.elsewhereProjects } }} }</span></span>
            @if (r.elsewhere < 1) { <mat-icon>add_circle</mat-icon> }
          </button>
        } @empty { <app-empty icon="engineering" /> }
      </mat-card>
    }`,
})
export class PointagePage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  readonly search = signal('');
  readonly choices = [{ days: 0.5, label: 'pointage.half' }, { days: 1, label: 'pointage.full' }];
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

  present(d: Pointage): PointageRow[] {
    return d.rows.filter((r) => this.value(r).days);
  }

  others(d: Pointage): PointageRow[] {
    const q = this.search().trim().toLocaleLowerCase();
    return d.rows.filter((r) => !this.value(r).days && `${r.name} ${r.position ?? ''}`.toLocaleLowerCase().includes(q));
  }

  /** A full day, or what is left of it if already pointed elsewhere. */
  add(r: PointageRow): void {
    this.set(r, { days: Math.min(1, 1 - r.elsewhere) });
    this.search.set('');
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
