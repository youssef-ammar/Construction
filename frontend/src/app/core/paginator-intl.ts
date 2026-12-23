import { Injectable, inject } from '@angular/core';
import { MatPaginatorIntl } from '@angular/material/paginator';
import { TranslateService } from '@ngx-translate/core';

@Injectable()
export class TranslatedPaginatorIntl extends MatPaginatorIntl {
  private readonly translate = inject(TranslateService);

  constructor() {
    super();
    this.translate
      .stream(['paging.perPage', 'paging.next', 'paging.previous', 'paging.first', 'paging.last'])
      .subscribe((t: Record<string, string>) => {
        this.itemsPerPageLabel = t['paging.perPage']!;
        this.nextPageLabel = t['paging.next']!;
        this.previousPageLabel = t['paging.previous']!;
        this.firstPageLabel = t['paging.first']!;
        this.lastPageLabel = t['paging.last']!;
        this.changes.next();
      });
  }

  override getRangeLabel = (page: number, size: number, length: number): string =>
    length === 0 ? '0' : `${page * size + 1}–${Math.min((page + 1) * size, length)} / ${length}`;
}
