import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, computed, inject, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSidenav, MatSidenavModule } from '@angular/material/sidenav';
import { MatToolbarModule } from '@angular/material/toolbar';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map, startWith } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { LANGUAGES } from '../core/language.service';
import { NotifyService } from '../core/notify.service';
import { ThemeService } from '../core/theme.service';
import { CompanySwitcher } from '../shared/company-switcher';
import { CommandPalette } from '../shared/command-palette';
import { UI } from '../shared/material';

@Component({
  imports: [...UI, CompanySwitcher, RouterOutlet, RouterLink, RouterLinkActive, MatSidenavModule, MatToolbarModule],
  template: `
    <mat-sidenav-container class="h-dvh">
      <mat-sidenav #sidenav class="rail" [mode]="narrow() ? 'over' : 'side'" [opened]="!narrow()">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true"><mat-icon>apartment</mat-icon></span>
          <div class="min-w-0">
            <div class="brand-name">{{ 'app.name' | translate }}</div>
            <div class="brand-company truncate">{{ auth.me()?.company?.name }}</div>
          </div>
        </div>
        <app-company-switcher />
        <nav [attr.aria-label]="'nav.main' | translate" class="px-3 pb-6">
          @for (group of groups(); track group.label) {
            <div class="nav-group">{{ group.label | translate }}</div>
            @for (item of group.items; track item.path) {
              <a [routerLink]="item.path" routerLinkActive="nav-active" ariaCurrentWhenActive="page" class="nav-link" (click)="narrow() && sidenav.close()">
                <mat-icon aria-hidden="true">{{ item.icon }}</mat-icon><span>{{ item.label | translate }}</span>
              </a>
            }
          }
        </nav>
      </mat-sidenav>

      <mat-sidenav-content>
        <mat-toolbar class="topbar sticky top-0 z-10">
          @if (narrow()) {
            <button mat-icon-button type="button" (click)="sidenav.toggle()" [attr.aria-label]="'nav.menu' | translate"><mat-icon>menu</mat-icon></button>
          }
          <nav [attr.aria-label]="'nav.breadcrumb' | translate" class="flex items-center gap-2 text-sm font-medium">
            @if (section(); as s) {
              <mat-icon class="muted crumb-icon" aria-hidden="true">{{ s.icon }}</mat-icon>
              <a [routerLink]="s.path" class="crumb">{{ s.label | translate }}</a>
            }
          </nav>
          <span class="flex-1"></span>
          <button type="button" class="jump" (click)="openPalette()" [attr.aria-label]="'palette.open' | translate">
            <mat-icon aria-hidden="true">bolt</mat-icon><span>{{ 'palette.open' | translate }}</span><kbd dir="ltr">{{ shortcut }}</kbd>
          </button>
          <button mat-icon-button type="button" (click)="theme.toggle()" [attr.aria-label]="'nav.theme' | translate">
            <mat-icon>{{ theme.dark() ? 'light_mode' : 'dark_mode' }}</mat-icon>
          </button>
          <button mat-icon-button type="button" [matMenuTriggerFor]="languages" [attr.aria-label]="'nav.language' | translate"><mat-icon>language</mat-icon></button>
          <span class="divider" aria-hidden="true"></span>
          <button mat-button type="button" class="account" [matMenuTriggerFor]="account">
            <span class="person">
              <app-avatar size="sm" [name]="fullName()" />
              <span class="hidden sm:inline">{{ auth.me()?.firstName }}</span>
              <mat-icon class="muted" aria-hidden="true">expand_more</mat-icon>
            </span>
          </button>
          <mat-menu #languages="matMenu">
            @for (l of langs; track l.code) { <button mat-menu-item type="button" (click)="setLanguage(l.code)">{{ l.label }}</button> }
          </mat-menu>
          <mat-menu #account="matMenu">
            <a mat-menu-item routerLink="/profile"><mat-icon>manage_accounts</mat-icon>{{ 'nav.profile' | translate }}</a>
            <button mat-menu-item type="button" (click)="auth.logout()"><mat-icon>logout</mat-icon>{{ 'nav.logout' | translate }}</button>
          </mat-menu>
        </mat-toolbar>
        <main class="mx-auto max-w-[1320px] p-4 md:p-8"><router-outlet /></main>
      </mat-sidenav-content>
    </mat-sidenav-container>`,
  host: { '(document:keydown)': 'hotkey($event)', '(pointermove)': 'light($event)' },
})
export class Shell {
  private readonly dialog = inject(MatDialog);
  readonly shortcut = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K';

  hotkey(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
    event.preventDefault();
    if (!this.dialog.openDialogs.length) this.openPalette();
  }

  openPalette(): void {
    this.dialog.open(CommandPalette, {
      data: [...this.items(), { path: '/profile', label: 'nav.profile', icon: 'manage_accounts' }],
      width: '620px', maxWidth: '94vw', position: { top: '12vh' }, panelClass: 'palette',
    });
  }

  /** Cards catch a soft light where the pointer is. */
  light(event: PointerEvent): void {
    const card = (event.target as Element).closest?.<HTMLElement>('.tile, mat-card');
    if (!card) return;
    const box = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${event.clientX - box.left}px`);
    card.style.setProperty('--my', `${event.clientY - box.top}px`);
  }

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
      { path: '/projects', group: 'nav.groupSetup', label: 'nav.projects', icon: 'apartment', show: true },
      { path: '/categories', group: 'nav.groupSetup', label: 'nav.categories', icon: 'category', show: this.auth.can('expenses.view') },
      { path: '/ouvriers', group: 'nav.groupSetup', label: 'nav.ouvriers', icon: 'engineering', show: this.auth.can('employees.manage_salary') },
      { path: '/quick', group: 'nav.groupDaily', label: 'nav.quick', icon: 'add_circle', show: this.auth.can('expenses.create') },
      { path: '/pointage', group: 'nav.groupDaily', label: 'nav.pointage', icon: 'how_to_reg', show: !!me?.permissions.any.includes('attendance.create') },
      { path: '/dashboard', group: 'nav.groupWork', label: 'nav.dashboard', icon: 'dashboard', show: true },
      { path: '/my-work', group: 'nav.groupWork', label: 'nav.mywork', icon: 'assignment_ind', show: true },
      { path: '/finance', group: 'nav.groupMoney', label: 'nav.finance', icon: 'request_quote', show: this.auth.can('expenses.view') },
      { path: '/statistics', group: 'nav.groupMoney', label: 'nav.statistics', icon: 'bar_chart', show: this.auth.can('payments.view') },
      { path: '/payroll', group: 'nav.groupMoney', label: 'nav.payroll', icon: 'payments', show: this.auth.can('employees.manage_salary') },
      { path: '/treasury', group: 'nav.groupMoney', label: 'nav.treasury', icon: 'account_balance', show: this.auth.can('payments.view') },
      { path: '/materials', group: 'nav.groupMoney', label: 'nav.materials', icon: 'inventory_2', show: this.auth.can('expenses.view') },
      { path: '/approvals', group: 'nav.groupWork', label: 'nav.approvals', icon: 'fact_check', show: ['daily_reports.approve', 'projects.approve', 'tasks.approve', 'attendance.approve'].some((p) => me?.permissions.any.includes(p)) },
      { path: '/workforce', group: 'nav.groupPeople', label: 'nav.workforce', icon: 'engineering', show: !!me?.permissions.any.includes('employees.view') },
      { path: '/time', group: 'nav.groupPeople', label: 'nav.time', icon: 'schedule', show: true },
      { path: '/clients', group: 'nav.groupDelivery', label: 'nav.clients', icon: 'handshake', show: this.auth.can('projects.view') },
      { path: '/users', group: 'nav.groupPeople', label: 'nav.users', icon: 'group', show: this.auth.can('users.view') },
      { path: '/roles', group: 'nav.groupAdmin', label: 'nav.roles', icon: 'admin_panel_settings', show: this.auth.can('roles.view') },
      { path: '/company', group: 'nav.groupAdmin', label: 'nav.company', icon: 'business', show: this.auth.can('company.view') },
      { path: '/audit', group: 'nav.groupAdmin', label: 'nav.audit', icon: 'history', show: this.auth.can('audit.view') },
      { path: '/platform', group: 'nav.groupAdmin', label: 'nav.platform', icon: 'domain_add', show: !!me?.isPlatformAdmin },
    ].filter((i) => i.show);
  });
  readonly groups = computed(() =>
    ['nav.groupSetup', 'nav.groupDaily', 'nav.groupWork', 'nav.groupMoney', 'nav.groupDelivery', 'nav.groupPeople', 'nav.groupAdmin']
      .map((label) => ({ label, items: this.items().filter((i) => i.group === label) }))
      .filter((g) => g.items.length),
  );
  readonly section = computed(() =>
    [...this.items(), { path: '/profile', label: 'nav.profile', icon: 'manage_accounts' }].find((i) => this.url().startsWith(i.path)),
  );
  readonly fullName = computed(() => `${this.auth.me()?.firstName ?? ''} ${this.auth.me()?.lastName ?? ''}`);
}
