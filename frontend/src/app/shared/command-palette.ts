import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { Router } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';

export interface PaletteEntry { path: string; label: string; icon: string }
interface Result { path: string[]; text: string; hint: string; icon: string }

/** Ctrl/⌘ K: jump to any screen the user can open, or to a project by name. */
@Component({
  imports: [MatDialogModule, MatIconModule, TranslatePipe],
  template: `
    <div class="palette-input">
      <mat-icon aria-hidden="true">bolt</mat-icon>
      <input #q role="combobox" aria-expanded="true" aria-controls="palette-list" autocomplete="off" [attr.aria-label]="'palette.open' | translate"
        [attr.aria-activedescendant]="'palette-' + active()" [placeholder]="'palette.placeholder' | translate" (input)="type(q.value)" (keydown)="key($event)" />
      <kbd>Esc</kbd>
    </div>
    <div id="palette-list" role="listbox" class="palette-list">
      @for (r of results(); track r.path.join('/')) {
        <button type="button" role="option" tabindex="-1" [id]="'palette-' + $index" [class.on]="$index === active()" [attr.aria-selected]="$index === active()"
          (mousemove)="active.set($index)" (click)="go(r)">
          <span class="icon-tile"><mat-icon aria-hidden="true">{{ r.icon }}</mat-icon></span>
          <span class="flex-1 truncate">{{ r.text }}</span><span class="muted text-xs">{{ r.hint }}</span>
        </button>
      } @empty { <p class="muted m-0 p-6 text-center">{{ 'common.empty' | translate }}</p> }
    </div>`,
})
export class CommandPalette {
  private readonly pages = inject<PaletteEntry[]>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<CommandPalette>);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  private readonly translate = inject(TranslateService);
  private readonly query = signal('');
  private readonly projects = signal<Result[]>([]);
  private ticket = 0;
  readonly active = signal(0);

  readonly results = computed<Result[]>(() => {
    const q = this.query().trim().toLocaleLowerCase();
    const pages = this.pages
      .map((p) => ({ path: [p.path], text: this.translate.instant(p.label) as string, hint: this.translate.instant('palette.page') as string, icon: p.icon }))
      .filter((p) => p.text.toLocaleLowerCase().includes(q));
    return [...this.projects(), ...pages];
  });

  constructor() {
    void this.search('');
  }

  type(value: string): void {
    this.query.set(value);
    this.active.set(0);
    void this.search(value.trim());
  }

  key(event: KeyboardEvent): void {
    const count = this.results().length;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count) {
      event.preventDefault();
      this.active.update((i) => (i + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
      document.getElementById(`palette-${this.active()}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      const result = this.results()[this.active()];
      if (result) this.go(result);
    }
  }

  go(result: Result): void {
    this.ref.close();
    void this.router.navigate(result.path);
  }

  /** The server only returns projects the caller may see. */
  private async search(q: string): Promise<void> {
    if (!this.pages.some((p) => p.path === '/projects')) return;
    const ticket = ++this.ticket;
    try {
      const page = await firstValueFrom(
        this.http.get<{ items: { id: string; name: string; reference: string }[] }>(`/api/v1/projects?pageSize=5&search=${encodeURIComponent(q)}`),
      );
      if (ticket === this.ticket) this.projects.set(page.items.map((p) => ({ path: ['/projects', p.id], text: p.name, hint: p.reference, icon: 'apartment' })));
    } catch {
      if (ticket === this.ticket) this.projects.set([]); // screens stay reachable without project results
    }
  }
}
