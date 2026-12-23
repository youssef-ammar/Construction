import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, computed, inject, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatSidenav, MatSidenavModule } from '@angular/material/sidenav';
import { MatToolbarModule } from '@angular/material/toolbar';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { LANGUAGES } from '../core/language.service';
import { NotifyService } from '../core/notify.service';
import { ThemeService } from '../core/theme.service';
import { UI } from '../shared/material';

@Component({
  imports: [...UI, RouterOutlet, RouterLink, RouterLinkActive, MatSidenavModule, MatToolbarModule],
  template: `
    <mat-sidenav-container class="h-dvh">
      <mat-sidenav #sidenav [mode]="narrow() ? 'over' : 'side'" [opened]="!narrow()" class="w-64">
        <div class="px-5 py-4">
          <div class="font-semibold">{{ 'app.name' | translate }}</div>
          <div class="muted truncate text-sm">{{ auth.me()?.company?.name }}</div>
        </div>
        <nav [attr.aria-label]="'nav.main' | translate" class="px-3">
          @for (item of items(); track item.path) {
            <a [routerLink]="item.path" routerLinkActive="nav-active" ariaCurrentWhenActive="page" class="nav-link" (click)="narrow() && sidenav.close()">
              <mat-icon aria-hidden="true">{{ item.icon }}</mat-icon><span>{{ item.label | translate }}</span>
            </a>
          }
        </nav>
      </mat-sidenav>

      <mat-sidenav-content>
        <mat-toolbar class="sticky top-0 z-10 border-b border-(--mat-sys-outline-variant)">
          @if (narrow()) {
            <button mat-icon-button type="button" (click)="sidenav.toggle()" [attr.aria-label]="'nav.menu' | translate"><mat-icon>menu</mat-icon></button>
          }
          <nav [attr.aria-label]="'nav.breadcrumb' | translate" class="flex items-center gap-1 text-sm">
            @if (section(); as s) { <a [routerLink]="s.path" class="muted">{{ s.label | translate }}</a> }
          </nav>
          <span class="flex-1"></span>
          <button mat-icon-button type="button" (click)="theme.toggle()" [attr.aria-label]="'nav.theme' | translate">
            <mat-icon>{{ theme.dark() ? 'light_mode' : 'dark_mode' }}</mat-icon>
          </button>
          <button mat-icon-button type="button" [matMenuTriggerFor]="languages" [attr.aria-label]="'nav.language' | translate"><mat-icon>language</mat-icon></button>
          <button mat-button type="button" [matMenuTriggerFor]="account">
            <mat-icon>account_circle</mat-icon><span class="hidden sm:inline">{{ auth.me()?.firstName }}</span>
          </button>
          <mat-menu #languages="matMenu">
            @for (l of langs; track l.code) { <button mat-menu-item type="button" (click)="setLanguage(l.code)">{{ l.label }}</button> }
          </mat-menu>
          <mat-menu #account="matMenu">
            <a mat-menu-item routerLink="/profile"><mat-icon>manage_accounts</mat-icon>{{ 'nav.profile' | translate }}</a>
            <button mat-menu-item type="button" (click)="auth.logout()"><mat-icon>logout</mat-icon>{{ 'nav.logout' | translate }}</button>
          </mat-menu>
        </mat-toolbar>
        <main class="mx-auto max-w-7xl p-4 md:p-6"><router-outlet /></main>
      </mat-sidenav-content>
    </mat-sidenav-container>`,
})
export class Shell {
  readonly auth = inject(AuthService);
  readonly theme = inject(ThemeService);
  private readonly notify = inject(NotifyService);
  readonly langs = LANGUAGES;
  readonly sidenav = viewChild.required(MatSidenav);

  readonly narrow = toSignal(inject(BreakpointObserver).observe('(max-width: 900px)').pipe(map((r) => r.matches)), { initialValue: false });
  private readonly router = inject(Router);
  private readonly url = toSignal(
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url), startWith(this.router.url)),
    { initialValue: '' },
  );

  setLanguage(code: string): void {
    this.auth.setLanguage(code).catch((e: unknown) => this.notify.error(e));
  }

  /** Only screens the user can open are listed. */
  readonly items = computed(() => {
    const me = this.auth.me();
    return [
      { path: '/dashboard', label: 'nav.dashboard', icon: 'dashboard', show: true },
      { path: '/my-work', label: 'nav.mywork', icon: 'assignment_ind', show: true },
      { path: '/projects', label: 'nav.projects', icon: 'apartment', show: true },
      { path: '/approvals', label: 'nav.approvals', icon: 'fact_check', show: ['daily_reports.approve', 'projects.approve', 'tasks.approve', 'attendance.approve'].some((p) => me?.permissions.any.includes(p)) },
      { path: '/workforce', label: 'nav.workforce', icon: 'engineering', show: !!me?.permissions.any.includes('employees.view') },
      { path: '/time', label: 'nav.time', icon: 'schedule', show: true },
      { path: '/clients', label: 'nav.clients', icon: 'handshake', show: this.auth.can('projects.view') },
      { path: '/users', label: 'nav.users', icon: 'group', show: this.auth.can('users.view') },
      { path: '/roles', label: 'nav.roles', icon: 'admin_panel_settings', show: this.auth.can('roles.view') },
      { path: '/company', label: 'nav.company', icon: 'business', show: this.auth.can('company.view') },
      { path: '/audit', label: 'nav.audit', icon: 'history', show: this.auth.can('audit.view') },
      { path: '/platform', label: 'nav.platform', icon: 'domain_add', show: !!me?.isPlatformAdmin },
    ].filter((i) => i.show);
  });
  readonly section = computed(() =>
    [...this.items(), { path: '/profile', label: 'nav.profile' }].find((i) => this.url().startsWith(i.path)),
  );
}
