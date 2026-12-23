import { DOCUMENT, Injectable, effect, inject, signal } from '@angular/core';

const KEY = 'erp.theme';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  readonly dark = signal(
    localStorage.getItem(KEY) === 'dark' || (!localStorage.getItem(KEY) && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches),
  );

  constructor() {
    effect(() => this.document.documentElement.classList.toggle('dark', this.dark()));
  }

  toggle(): void {
    this.dark.update((v) => !v);
    localStorage.setItem(KEY, this.dark() ? 'dark' : 'light');
  }
}
