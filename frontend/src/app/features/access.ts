import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { firstValueFrom } from 'rxjs';
import { User } from '../core/models';
import { PAGES, Page, Pages } from '../core/pages';
import { NotifyService } from '../core/notify.service';
import { UI } from '../shared/material';

/** The pages a user may open, and whether they see the amounts there. */
@Component({
  imports: [...UI, MatSlideToggleModule],
  template: `
    <h2 mat-dialog-title>{{ 'access.title' | translate }} · {{ user.firstName }} {{ user.lastName }}</h2>
    <mat-dialog-content>
      <p class="muted">{{ 'access.hint' | translate }}</p>
      @if (old()) { <p class="notice info"><mat-icon aria-hidden="true">info</mat-icon><span>{{ 'access.old' | translate }}</span></p> }
      <table class="w-full">
        <thead><tr>
          <th scope="col" class="py-2 text-start">{{ 'access.page' | translate }}</th>
          <th scope="col" class="w-20 py-2">{{ 'access.open' | translate }}</th>
          <th scope="col" class="w-20 py-2">{{ 'access.amounts' | translate }}</th>
        </tr></thead>
        <tbody>
          @for (p of list; track p) {
            <tr class="border-t">
              <th scope="row" class="py-2 text-start font-normal">{{ 'nav.' + p | translate }}</th>
              <td class="py-2 text-center"><mat-slide-toggle [checked]="p in pages()" (change)="open(p, $event.checked)" [aria-label]="('access.open' | translate) + ' · ' + ('nav.' + p | translate)" /></td>
              <td class="py-2 text-center"><mat-slide-toggle [checked]="!!pages()[p]" [disabled]="!(p in pages())" (change)="amounts(p, $event.checked)" [aria-label]="('access.amounts' | translate) + ' · ' + ('nav.' + p | translate)" /></td>
            </tr>
          }
        </tbody>
      </table>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>{{ 'common.cancel' | translate }}</button>
      <button mat-flat-button type="button" (click)="save()" [disabled]="!loaded() || busy()">{{ 'common.save' | translate }}</button>
    </mat-dialog-actions>`,
})
export class AccessDialog {
  readonly user = inject<User>(MAT_DIALOG_DATA);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly ref = inject(MatDialogRef<AccessDialog>);
  /** In the order of the menu. */
  readonly list: readonly Page[] = ['projects', 'categories', ...PAGES.filter((p) => p !== 'projects' && p !== 'categories')];
  readonly pages = signal<Pages>({});
  readonly old = signal(false);
  /** Saving replaces the list, so it waits for the current one. */
  readonly loaded = signal(false);
  readonly busy = signal(false);
  private readonly url = `/api/v1/users/${this.user.id}/access`;

  constructor() {
    void this.load();
  }

  open(page: Page, on: boolean): void {
    this.pages.update(({ [page]: _, ...rest }) => (on ? { ...rest, [page]: true } : rest));
  }

  amounts(page: Page, on: boolean): void {
    this.pages.update((pages) => ({ ...pages, [page]: on }));
  }

  async save(): Promise<void> {
    this.busy.set(true);
    try {
      const pages = Object.entries(this.pages()).map(([page, amounts]) => ({ page, amounts }));
      await firstValueFrom(this.http.put(this.url, { pages }));
      this.notify.success();
      this.ref.close(true);
    } catch (e) {
      this.notify.error(e);
      this.busy.set(false);
    }
  }

  private async load(): Promise<void> {
    try {
      const { pages } = await firstValueFrom(this.http.get<{ pages: Pages | null }>(this.url));
      this.pages.set(pages ?? {});
      this.old.set(!pages && this.user.roles.length > 0);
      this.loaded.set(true);
    } catch (e) {
      this.notify.error(e);
    }
  }
}
