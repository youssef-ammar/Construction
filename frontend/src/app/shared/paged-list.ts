import { HttpClient, HttpParams } from '@angular/common/http';
import { DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PageEvent } from '@angular/material/paginator';
import { Subject, catchError, of, switchMap } from 'rxjs';
import { Page } from '../core/models';

/** Server-side paging state for a list screen. Create it in a component field initialiser. */
export class PagedList<T> {
  private readonly http = inject(HttpClient);
  private readonly trigger = new Subject<void>();

  readonly items = signal<T[]>([]);
  readonly total = signal(0);
  readonly loading = signal(true);
  readonly failed = signal<unknown>(null);
  page = 0;
  pageSize = 25;
  private filters: Record<string, string> = {};

  /** A function URL may depend on component inputs: call reload() once they are set. */
  constructor(url: string | (() => string)) {
    this.trigger
      .pipe(
        // switchMap drops the response of an outdated search.
        switchMap(() => {
          this.loading.set(true);
          this.failed.set(null);
          const params = new HttpParams({ fromObject: { ...this.filters, page: this.page + 1, pageSize: this.pageSize } });
          return this.http.get<Page<T>>(typeof url === 'string' ? url : url(), { params }).pipe(catchError((e: unknown) => (this.failed.set(e), of(null))));
        }),
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe((res) => {
        this.items.set(res?.items ?? []);
        this.total.set(res?.total ?? 0);
        this.loading.set(false);
      });
    if (typeof url === 'string') this.reload();
  }

  reload(): void {
    this.trigger.next();
  }

  filter(name: string, value: string): void {
    if (value) this.filters[name] = value;
    else delete this.filters[name];
    this.page = 0;
    this.reload();
  }

  paginate(event: PageEvent): void {
    this.page = event.pageIndex;
    this.pageSize = event.pageSize;
    this.reload();
  }
}
