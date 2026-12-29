import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { PagedList } from './paged-list';
import { HttpClient } from '@angular/common/http';
import { Component, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { NotifyService } from '../core/notify.service';
import { Avatar, Empty } from './ui';

/** A screen's server data with its loading and failure state. Create in a field initialiser. */
export class Fetched<T> {
  private readonly http = inject(HttpClient);
  readonly data = signal<T | null>(null);
  readonly loading = signal(false);
  readonly error = signal<unknown>(null);
  private latest = 0;

  constructor(private readonly url: () => string) {}

  async load(): Promise<void> {
    const ticket = ++this.latest;
    this.loading.set(true);
    this.error.set(null);
    try {
      const value = await firstValueFrom(this.http.get<T>(this.url()));
      if (ticket === this.latest) this.data.set(value); // ignore an outdated answer
    } catch (e) {
      if (ticket === this.latest) this.error.set(e);
    }
    if (ticket === this.latest) this.loading.set(false);
  }
}

/** Runs a change, reports the outcome, then refreshes. */
export function actor(): (work: () => Promise<unknown>, after?: () => unknown, done?: string) => Promise<boolean> {
  const notify = inject(NotifyService);
  return async (work, after, done) => {
    try {
      await work();
      notify.success(done);
      await after?.();
      return true;
    } catch (e) {
      notify.error(e);
      await after?.();
      return false;
    }
  };
}

/** Downloads through HttpClient so the request carries the access token. */
export function downloader(): (url: string, name: string) => Promise<void> {
  const http = inject(HttpClient);
  const notify = inject(NotifyService);
  return async (url, name) => {
    try {
      const href = URL.createObjectURL(await firstValueFrom(http.get(url, { responseType: 'blob' })));
      const a = Object.assign(document.createElement('a'), { href, download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (e) {
      notify.error(e);
    }
  };
}

/** Search box, table and paginator around a server-paged list. */
@Component({
  selector: 'app-paged',
  imports: [MatCardModule, MatIconModule, MatFormFieldModule, MatInputModule, MatPaginatorModule, MatProgressBarModule, TranslatePipe],
  template: `
    @if (searchable()) {
      <mat-form-field class="mb-3 w-full max-w-sm">
        <mat-icon matPrefix aria-hidden="true">search</mat-icon>
        <mat-label>{{ 'common.search' | translate }}</mat-label>
        <input matInput #q (input)="search(q.value)" />
      </mat-form-field>
    }
    @if (list().loading()) { <mat-progress-bar mode="indeterminate" /> }
    @if (list().failed()) { <p class="error-text" role="alert">{{ notify.message(list().failed()) }}</p> }
    <mat-card appearance="outlined"><ng-content />
    <mat-paginator [length]="list().total()" [pageIndex]="list().page" [pageSize]="list().pageSize" [pageSizeOptions]="[10, 25, 50, 100]" (page)="list().paginate($event)" /></mat-card>`,
})
export class Paged {
  readonly list = input.required<PagedList<unknown>>();
  readonly searchable = input(true);
  readonly notify = inject(NotifyService);
  private timer?: ReturnType<typeof setTimeout>;

  search(value: string): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.list().filter('search', value.trim()), 300);
  }
}

export interface Column<T> {
  label: string;
  value: (row: T) => string | number | null | undefined;
  /** Returning a status code draws the cell as a badge. */
  badge?: (row: T) => string;
  link?: (row: T) => string[];
  /** Draws the value's initials beside it (people, companies). */
  avatar?: boolean;
}
export interface RowAction<T> {
  icon: string;
  label: string;
  run: (row: T) => void;
  show?: (row: T) => boolean;
}

@Component({
  selector: 'app-table',
  imports: [MatButtonModule, MatIconModule, MatTooltipModule, RouterLink, TranslatePipe, Avatar, Empty],
  template: `
    <div class="table-scroll">
      <table class="data">
        <thead><tr>
          @for (c of columns(); track c.label) { <th scope="col">{{ c.label | translate }}</th> }
          @if (actions().length) { <th scope="col"><span class="sr-only">{{ 'common.actions' | translate }}</span></th> }
        </tr></thead>
        <tbody>
          @for (row of rows(); track $index) {
            <tr>
              @for (c of columns(); track c.label) {
                <td [attr.data-label]="c.label | translate">
                  <div [class.person]="c.avatar">
                    @if (c.avatar) { <app-avatar size="sm" [name]="'' + (c.value(row) ?? '')" /> }
                    @if (c.link) { <a [routerLink]="c.link(row)">{{ c.value(row) }}</a> }
                    @else if (c.badge) { <span class="badge" [attr.data-status]="c.badge(row)">{{ c.value(row) }}</span> }
                    @else { <span>{{ c.value(row) ?? '—' }}</span> }
                  </div>
                </td>
              }
              @if (actions().length) {
                <td class="row-actions whitespace-nowrap text-end">
                  @for (a of actions(); track a.label) {
                    @if (!a.show || a.show(row)) {
                      <button mat-icon-button type="button" (click)="a.run(row)" [matTooltip]="a.label | translate" [attr.aria-label]="a.label | translate">
                        <mat-icon>{{ a.icon }}</mat-icon><span class="act-label" aria-hidden="true">{{ a.label | translate }}</span>
                      </button>
                    }
                  }
                </td>
              }
            </tr>
          }
        </tbody>
      </table>
      @if (!rows().length) { <app-empty /> }
    </div>`,
})
export class DataTable<T> {
  readonly rows = input.required<T[]>();
  readonly columns = input.required<Column<T>[]>();
  readonly actions = input<RowAction<T>[]>([]);
}
