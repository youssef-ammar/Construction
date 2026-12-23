import { Component, inject, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { NotifyService } from '../core/notify.service';

@Component({
  selector: 'app-page-header',
  template: `<header class="mb-4 flex flex-wrap items-center justify-between gap-3">
    <h1 class="m-0 text-xl font-semibold">{{ heading() }}</h1>
    <div class="flex flex-wrap items-center gap-2"><ng-content /></div>
  </header>`,
})
export class PageHeader {
  readonly heading = input.required<string>();
}

/** The one place loading, failure and empty states are drawn. */
@Component({
  selector: 'app-state',
  imports: [MatProgressBarModule, MatButtonModule, TranslatePipe],
  template: `
    @if (loading()) { <mat-progress-bar mode="indeterminate" [attr.aria-label]="'common.loading' | translate" /> }
    @else if (error()) {
      <div class="p-6 text-center" role="alert">
        <p>{{ notify.message(error()) }}</p>
        <button mat-stroked-button type="button" (click)="retry.emit()">{{ 'common.retry' | translate }}</button>
      </div>
    } @else if (empty()) { <p class="muted p-6 text-center">{{ 'common.empty' | translate }}</p> }
  `,
})
export class State {
  readonly notify = inject(NotifyService);
  readonly loading = input(false);
  readonly error = input<unknown>(null);
  readonly empty = input(false);
  readonly retry = output<void>();
}

@Component({
  imports: [MatDialogModule, MatButtonModule, TranslatePipe],
  template: `<mat-dialog-content>{{ data | translate }}</mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>{{ 'common.cancel' | translate }}</button>
      <button mat-flat-button [mat-dialog-close]="true">{{ 'common.confirm' | translate }}</button>
    </mat-dialog-actions>`,
})
class ConfirmDialog {
  readonly data = inject<string>(MAT_DIALOG_DATA);
}

export function confirmer(): (messageKey: string) => Promise<boolean> {
  const dialog = inject(MatDialog);
  return async (messageKey) => !!(await firstValueFrom(dialog.open(ConfirmDialog, { data: messageKey, maxWidth: 420 }).afterClosed()));
}

