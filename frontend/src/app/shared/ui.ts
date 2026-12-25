import { Component, computed, inject, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { NotifyService } from '../core/notify.service';

@Component({
  selector: 'app-page-header',
  template: `<header class="mb-6 flex flex-wrap items-end justify-between gap-3">
    <div class="min-w-0">
      @if (eyebrow()) { <div class="muted mono mb-1">{{ eyebrow() }}</div> }
      <h1 class="m-0 text-2xl font-bold tracking-tight">{{ heading() }}</h1>
      @if (subtitle()) { <p class="muted m-0 mt-1">{{ subtitle() }}</p> }
    </div>
    <div class="flex flex-wrap items-center gap-2"><ng-content /></div>
  </header>`,
})
export class PageHeader {
  readonly heading = input.required<string>();
  readonly eyebrow = input<string>();
  readonly subtitle = input<string>();
}

/** Initials in a circle, so people and companies can be told apart at a glance. Decorative: the name is beside it. */
@Component({
  selector: 'app-avatar',
  template: `<span class="avatar" [class.sm]="size() === 'sm'" [class.lg]="size() === 'lg'" aria-hidden="true">{{ initials() }}</span>`,
})
export class Avatar {
  readonly name = input.required<string>();
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  readonly initials = computed(() => {
    const words = this.name().trim().split(/\s+/);
    return [words[0], words.length > 1 ? words.at(-1) : ''].map((w) => [...(w ?? '')][0] ?? '').join('');
  });
}

@Component({
  selector: 'app-empty',
  imports: [MatIconModule, TranslatePipe],
  template: `<p class="empty"><mat-icon aria-hidden="true">{{ icon() }}</mat-icon><span>{{ 'common.empty' | translate }}</span></p>`,
})
export class Empty {
  readonly icon = input('inbox');
}

/** The one place loading, failure and empty states are drawn. */
@Component({
  selector: 'app-state',
  imports: [MatProgressBarModule, MatButtonModule, TranslatePipe, Empty],
  template: `
    @if (loading()) { <mat-progress-bar mode="indeterminate" [attr.aria-label]="'common.loading' | translate" /> }
    @else if (error()) {
      <div class="empty" role="alert">
        <p class="notice m-0">{{ notify.message(error()) }}</p>
        <button mat-stroked-button type="button" (click)="retry.emit()">{{ 'common.retry' | translate }}</button>
      </div>
    } @else if (empty()) { <app-empty /> }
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

