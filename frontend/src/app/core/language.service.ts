import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';

export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'fr', label: 'Français' },
  { code: 'ar', label: 'العربية' },
] as const;

const KEY = 'erp.language';
const DEFAULT = 'fr';
const direction = (lang: string) => (lang === 'ar' ? 'rtl' : 'ltr');

@Injectable({ providedIn: 'root' })
export class LanguageService {
  private readonly translate = inject(TranslateService);
  private readonly document = inject(DOCUMENT);
  readonly current = signal<string>(DEFAULT);

  /** Called once at startup, before any component renders. */
  init(): void {
    this.apply(localStorage.getItem(KEY) ?? DEFAULT);
  }

  use(lang: string): void {
    if (lang === this.current() || !LANGUAGES.some((l) => l.code === lang)) return;
    const flips = direction(lang) !== direction(this.current());
    this.apply(lang);
    // Material overlays read the text direction when created, so a direction change reloads the app.
    if (flips) this.document.defaultView?.location.reload();
  }

  private apply(lang: string): void {
    localStorage.setItem(KEY, lang);
    this.current.set(lang);
    this.document.documentElement.lang = lang;
    this.document.documentElement.dir = direction(lang);
    this.translate.use(lang);
  }
}
