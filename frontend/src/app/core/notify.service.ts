import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslateService } from '@ngx-translate/core';

@Injectable({ providedIn: 'root' })
export class NotifyService {
  private readonly snack = inject(MatSnackBar);
  private readonly translate = inject(TranslateService);

  success(key = 'common.saved'): void {
    this.snack.open(this.translate.instant(key), undefined, { duration: 3000 });
  }

  error(error: unknown): void {
    this.snack.open(this.message(error), this.translate.instant('common.close'), { duration: 8000 });
  }

  /** Translates the API's error code, falling back to its message. */
  message(error: unknown): string {
    if (!(error instanceof HttpErrorResponse)) return this.translate.instant('errors.INTERNAL_ERROR');
    if (error.status === 0) return this.translate.instant('errors.OFFLINE');
    const body = error.error as { code?: string; message?: string; details?: string[] } | null;
    const key = `errors.${body?.code}`;
    const text = this.translate.instant(key) as string;
    const base = text === key ? body?.message ?? this.translate.instant('errors.INTERNAL_ERROR') : text;
    return body?.details?.length ? `${base}: ${body.details.join(', ')}` : base;
  }
}
