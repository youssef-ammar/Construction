import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { Validators } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { AccessDialog } from './access';
import { AuthService } from '../core/auth.service';
import { Department, User } from '../core/models';
import { NotifyService } from '../core/notify.service';
import { Field, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { PagedList } from '../shared/paged-list';
import { confirmer } from '../shared/ui';

@Component({
  imports: [...UI, DatePipe],
  template: `
    <app-page-header [heading]="'nav.users' | translate">
      @if (auth.can('users.create')) {
        <button mat-flat-button type="button" (click)="create()"><mat-icon>person_add</mat-icon>{{ 'users.new' | translate }}</button>
      }
    </app-page-header>
    <div class="filters">
      <mat-form-field class="grow"><mat-icon matPrefix aria-hidden="true">search</mat-icon><mat-label>{{ 'common.search' | translate }}</mat-label>
        <input matInput #q (input)="list.filter('search', q.value)" /></mat-form-field>
      <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'common.status' | translate }}</mat-label>
        <mat-select value="" (selectionChange)="list.filter('status', $event.value)">
          <mat-option value="">{{ 'common.all' | translate }}</mat-option>
          <mat-option value="ACTIVE">{{ 'users.status_ACTIVE' | translate }}</mat-option>
          <mat-option value="DISABLED">{{ 'users.status_DISABLED' | translate }}</mat-option>
        </mat-select></mat-form-field>
    </div>
    <mat-card appearance="outlined">
      <div class="table-scroll">
        <table mat-table [dataSource]="list.items()">
          <ng-container matColumnDef="name"><th mat-header-cell *matHeaderCellDef>{{ 'common.name' | translate }}</th>
            <td mat-cell *matCellDef="let u"><div class="person py-2"><app-avatar [name]="u.firstName + ' ' + u.lastName" /><div><div class="row-title">{{ u.firstName }} {{ u.lastName }}</div><div class="muted text-xs" dir="ltr">{{ u.email }}</div></div></div></td></ng-container>
          <ng-container matColumnDef="roles"><th mat-header-cell *matHeaderCellDef>{{ 'access.title' | translate }}</th>
            <td mat-cell *matCellDef="let u">@if (u.restricted && !isOwner(u)) { <span class="badge">{{ 'access.custom' | translate }}</span> } @else { @for (r of u.roles; track r.id) { <span class="badge me-1">{{ r.name }}</span> } }</td></ng-container>
          <ng-container matColumnDef="status"><th mat-header-cell *matHeaderCellDef>{{ 'common.status' | translate }}</th>
            <td mat-cell *matCellDef="let u"><span class="badge" [attr.data-status]="u.status">{{ 'users.status_' + u.status | translate }}</span></td></ng-container>
          <ng-container matColumnDef="login"><th mat-header-cell *matHeaderCellDef>{{ 'users.lastLogin' | translate }}</th>
            <td mat-cell *matCellDef="let u">{{ u.lastLoginAt ? (u.lastLoginAt | date: 'short') : '—' }}</td></ng-container>
          <ng-container matColumnDef="actions"><th mat-header-cell *matHeaderCellDef><span class="sr-only">{{ 'common.actions' | translate }}</span></th>
            <td mat-cell *matCellDef="let u">
              <button mat-icon-button type="button" [matMenuTriggerFor]="menu" [matMenuTriggerData]="{ u: u }" [attr.aria-label]="'common.actions' | translate"><mat-icon>more_vert</mat-icon></button>
            </td></ng-container>
          <tr mat-header-row *matHeaderRowDef="columns"></tr>
          <tr mat-row *matRowDef="let row; columns: columns"></tr>
        </table>
      </div>
      <app-state [loading]="list.loading()" [error]="list.failed()" [empty]="!list.total()" (retry)="list.reload()" />
      <mat-paginator [length]="list.total()" [pageIndex]="list.page" [pageSize]="list.pageSize" [pageSizeOptions]="[10, 25, 50, 100]" (page)="list.paginate($event)" />
    </mat-card>

    <mat-menu #menu="matMenu">
      <ng-template matMenuContent let-u="u">
        @if (auth.can('users.update')) { <button mat-menu-item (click)="edit(u)">{{ 'common.edit' | translate }}</button> }
        @if (u.id !== auth.me()?.id) {
          @if (auth.can('permissions.manage') && !isOwner(u)) { <button mat-menu-item (click)="access(u)">{{ 'access.title' | translate }}</button> }
          @if (auth.can('users.manage')) {
            @if (u.status === 'ACTIVE') {
              <button mat-menu-item (click)="action(u, 'password-link', 'users.invited')">{{ 'users.sendLink' | translate }}</button>
              <button mat-menu-item (click)="endSessions(u)">{{ 'users.endSessions' | translate }}</button>
              <button mat-menu-item (click)="deactivate(u)">{{ 'users.deactivate' | translate }}</button>
            } @else { <button mat-menu-item (click)="action(u, 'activate')">{{ 'users.activate' | translate }}</button> }
          }
        }
      </ng-template>
    </mat-menu>`,
})
export class UsersPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);
  private readonly form = formOpener();
  private readonly confirm = confirmer();
  readonly list = new PagedList<User>('/api/v1/users');
  readonly columns = ['name', 'roles', 'status', 'login', 'actions'];

  async create(): Promise<void> {
    await this.guarded(async () => {
      let created: User | null = null;
      let sent = true;
      const saved = await this.form({
        title: 'users.new',
        fields: [
          { name: 'firstName', label: 'profile.firstName', validators: [Validators.required] },
          { name: 'lastName', label: 'profile.lastName', validators: [Validators.required] },
          { name: 'email', label: 'auth.email', type: 'email', validators: [Validators.required, Validators.email], wide: true },
          { name: 'phone', label: 'profile.phone' },
          ...(await this.departmentField(null)),
        ],
        save: async (v) => {
          const body = { ...v, roleIds: [], departmentId: v['departmentId'] || undefined };
          const user = await firstValueFrom(this.http.post<User & { invitationSent: boolean }>('/api/v1/users', body));
          sent = user.invitationSent;
          created = user;
        },
      });
      if (!saved) return;
      this.notify.success(sent ? 'users.invited' : 'users.inviteFailed');
      this.list.reload();
      // A new account can do nothing until its pages are chosen.
      if (created && this.auth.can('permissions.manage')) this.access(created);
    });
  }

  async edit(u: User): Promise<void> {
    await this.guarded(async () => {
      const saved = await this.form({
        title: 'common.edit',
        fields: [
          { name: 'firstName', label: 'profile.firstName', value: u.firstName, validators: [Validators.required] },
          { name: 'lastName', label: 'profile.lastName', value: u.lastName, validators: [Validators.required] },
          { name: 'phone', label: 'profile.phone', value: u.phone },
          ...(await this.departmentField(u.department?.id ?? null)),
        ],
        save: (v) => firstValueFrom(this.http.patch(`/api/v1/users/${u.id}`, { ...v, ...('departmentId' in v && { departmentId: v['departmentId'] || null }) })),
      });
      if (saved) this.list.reload();
    });
  }

  isOwner(u: User): boolean {
    return u.roles.some((r) => r.key === 'company_owner');
  }

  access(u: User): void {
    this.dialog.open(AccessDialog, { data: u, width: '520px', maxWidth: '95vw' }).afterClosed()
      .subscribe((saved) => saved && this.list.reload());
  }

  async deactivate(u: User): Promise<void> {
    if (await this.confirm('users.deactivateAsk')) await this.action(u, 'deactivate');
  }

  async action(u: User, path: 'activate' | 'deactivate' | 'password-link', done = 'common.saved'): Promise<void> {
    await this.guarded(async () => {
      await firstValueFrom(this.http.post(`/api/v1/users/${u.id}/${path}`, {}));
      this.notify.success(done);
      this.list.reload();
    });
  }

  async endSessions(u: User): Promise<void> {
    await this.guarded(async () => {
      await firstValueFrom(this.http.delete(`/api/v1/users/${u.id}/sessions`));
      this.notify.success();
    });
  }

  private async departmentField(selected: string | null): Promise<Field[]> {
    if (!this.auth.can('departments.view')) return [];
    const departments = await firstValueFrom(this.http.get<Department[]>('/api/v1/departments'));
    return [{
      name: 'departmentId', label: 'users.department', type: 'select', value: selected ?? '',
      options: [{ value: '', labelKey: 'common.none' }, ...departments.map((d) => ({ value: d.id, label: d.name }))],
    }];
  }

  private async guarded(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (e) {
      this.notify.error(e);
    }
  }
}
