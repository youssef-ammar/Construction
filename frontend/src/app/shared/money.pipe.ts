import { Pipe, PipeTransform, inject } from '@angular/core';
import { LanguageService } from '../core/language.service';

/** Formats the API's decimal strings without converting them to floating point. */
@Pipe({ name: 'money', pure: false })
export class MoneyPipe implements PipeTransform {
  private readonly language = inject(LanguageService);

  transform(value: string | null | undefined, currency: string): string {
    if (value === null || value === undefined) return '—';
    // Hidden by the server, or worked out from something that was.
    if (value === '•••' || value === 'NaN') return '•••';
    const locale = this.language.current() === 'ar' ? 'ar-u-nu-latn' : this.language.current();
    // Intl accepts decimal strings exactly; TypeScript's lib types only list numbers.
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value as unknown as number);
  }
}
