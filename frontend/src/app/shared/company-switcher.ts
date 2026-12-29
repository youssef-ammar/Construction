import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { OwnCompany } from '../core/models';
import { NotifyService } from '../core/notify.service';
import { formOpener } from './form-dialog';
import { UI } from './material';

/** The company you are in and, for people who have several, the way to the others. */
@Component({
  selector: 'app-company-switcher',
  imports: [...UI],
  template: `
    @if (open()) {
      <button type="button" class="company-switch" [matMenuTriggerFor]="menu" [disabled]="busy()">
        <mat-icon aria-hidden="true">domain</mat-icon>
        <span class="min-w-0 flex-1"><small>{{ 'companies.current' | translate }}</small><b class="truncate">{{ auth.me()?.company?.name }}</b></span>
        <mat-icon aria-hidden="true">unfold_more</mat-icon>
      </button>
      <mat-menu #menu="matMenu">
        @for (c of companies(); track c.id) {
          <button mat-menu-item type="button" [disabled]="c.current" (click)="go(c.id)">
            <mat-icon>{{ c.current ? 'check_circle' : 'domain' }}</mat-icon>{{ c.name }}
          </button>
        }
        @if (auth.me()?.isPlatformAdmin) {
          <button mat-menu-item type="button" (click)="create()"><mat-icon>add</mat-icon>{{ 'companies.add' | translate }}</button>
        }
      </mat-menu>
    }`,
})
export class CompanySwitcher {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly form = formOpener();
  readonly companies = signal<OwnCompany[]>([]);
  readonly busy = signal(false);
  readonly open = computed(() => this.companies().length > 1 || !!this.auth.me()?.isPlatformAdmin);

  constructor() {
    // Without the list the menu still works for everything else.
    firstValueFrom(this.http.get<OwnCompany[]>('/api/v1/auth/companies')).then((list) => this.companies.set(list), () => undefined);
  }

  async go(id: string): Promise<void> {
    this.busy.set(true);
    try {
      await this.auth.switchCompany(id);
    } catch (e) {
      this.notify.error(e);
      this.busy.set(false);
    }
  }

  async create(): Promise<void> {
    let id = '';
    const saved = await this.form({
      title: 'companies.add',
      fields: [
        { name: 'name', label: 'common.name', validators: [Validators.required, Validators.minLength(2)], wide: true },
        { name: 'currency', label: 'company.currency', value: this.auth.me()?.company.currency, validators: [Validators.required, Validators.pattern(/^[A-Z]{3}$/)] },
      ],
      save: async (v) => (id = (await firstValueFrom(this.http.post<{ id: string }>('/api/v1/auth/companies', v))).id),
    });
    if (saved) await this.go(id);
  }
}
