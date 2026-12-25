import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Catalog, Department, Override, Page, Project, Role, User } from '../core/models';
import { NotifyService } from '../core/notify.service';
import { Field, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { PagedList } from '../shared/paged-list';
import { confirmer } from '../shared/ui';

@Component({
  imports: [...UI],
  template: `
    <h2 mat-dialog-title>{{ 'users.overrides' | translate }} · {{ user.firstName }} {{ user.lastName }}</h2>
    <mat-dialog-content>
      <p class="muted">{{ 'users.overridesHint' | translate }}</p>
      @for (o of overrides(); track $index) {
        <div class="row">
          <span dir="ltr">{{ o.permission }}</span>
          <span class="badge">{{ (o.effect === 'ALLOW' ? 'users.allow' : 'users.deny') | translate }}</span>
          <span class="muted">{{ o.projectId ? projectName(o.projectId) : ('users.everywhere' | translate) }}</span>
          <button mat-icon-button type="button" (click)="remove($index)" [attr.aria-label]="'common.remove' | translate"><mat-icon>close</mat-icon></button>
        </div>
      }
      <form [formGroup]="form" (ngSubmit)="add()" class="form-grid mt-3">
        <mat-form-field><mat-label>{{ 'users.permission' | translate }}</mat-label>
          <mat-select formControlName="permission">@for (p of permissions(); track p) { <mat-option [value]="p">{{ p }}</mat-option> }</mat-select></mat-form-field>
        <mat-form-field><mat-label>{{ 'users.effect' | translate }}</mat-label>
          <mat-select formControlName="effect">
            <mat-option value="ALLOW">{{ 'users.allow' | translate }}</mat-option>
            <mat-option value="DENY">{{ 'users.deny' | translate }}</mat-option>
          </mat-select></mat-form-field>
        <mat-form-field class="col-span-full"><mat-label>{{ 'users.scope' | translate }}</mat-label>
          <mat-select formControlName="projectId">
            <mat-option value="">{{ 'users.everywhere' | translate }}</mat-option>
            @for (p of projects(); track p.id) { <mat-option [value]="p.id">{{ p.reference }} · {{ p.name }}</mat-option> }
          </mat-select></mat-form-field>
        <div><button mat-stroked-button [disabled]="form.invalid">{{ 'common.add' | translate }}</button></div>
      </form>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>{{ 'common.cancel' | translate }}</button>
      <button mat-flat-button type="button" (click)="save()" [disabled]="!loaded()">{{ 'common.save' | translate }}</button>
    </mat-dialog-actions>`,
})
export class OverridesDialog {
  readonly user = inject<User>(MAT_DIALOG_DATA);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);
  private readonly fb = inject(NonNullableFormBuilder);
  readonly overrides = signal<Override[]>([]);
  readonly permissions = signal<string[]>([]);
  readonly projects = signal<Project[]>([]);
  /** Saving replaces the list, so it is disabled until the current list has loaded. */
  readonly loaded = signal(false);
  readonly form = this.fb.group({ permission: ['', Validators.required], effect: this.fb.control<'ALLOW' | 'DENY'>('DENY'), projectId: [''] });

  constructor() {
    void this.load();
  }

  projectName(id: string): string {
    return this.projects().find((p) => p.id === id)?.name ?? id;
  }

  add(): void {
    const { permission, effect, projectId } = this.form.getRawValue();
    const next: Override = { permission, effect, projectId: projectId || null };
    this.overrides.update((list) => [...list.filter((o) => o.permission !== permission || o.projectId !== next.projectId), next]);
  }

  remove(index: number): void {
    this.overrides.update((list) => list.filter((_, i) => i !== index));
  }

  async save(): Promise<void> {
    try {
      await firstValueFrom(this.http.put(`/api/v1/users/${this.user.id}/overrides`, { overrides: this.overrides() }));
      this.notify.success();
      this.dialog.closeAll();
    } catch (e) {
      this.notify.error(e);
    }
  }

  private async load(): Promise<void> {
    try {
      this.permissions.set((await firstValueFrom(this.http.get<Catalog>('/api/v1/permissions'))).permissions);
      this.projects.set((await firstValueFrom(this.http.get<Page<Project>>('/api/v1/projects?pageSize=100'))).items);
      this.overrides.set(await firstValueFrom(this.http.get<Override[]>(`/api/v1/users/${this.user.id}/overrides`)));
      this.loaded.set(true);
    } catch (e) {
      this.notify.error(e);
    }
  }
}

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
          <ng-container matColumnDef="roles"><th mat-header-cell *matHeaderCellDef>{{ 'users.roles' | translate }}</th>
            <td mat-cell *matCellDef="let u">@for (r of u.roles; track r.id) { <span class="badge me-1">{{ r.name }}</span> }</td></ng-container>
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
          @if (auth.can('users.assign')) { <button mat-menu-item (click)="roles(u)">{{ 'users.roles' | translate }}</button> }
          @if (auth.can('permissions.manage')) { <button mat-menu-item (click)="overrides(u)">{{ 'users.overrides' | translate }}</button> }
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
      const roleField = this.auth.can('users.assign') ? [await this.roleField([])] : [];
      let sent = true;
      const saved = await this.form({
        title: 'users.new',
        fields: [
          { name: 'firstName', label: 'profile.firstName', validators: [Validators.required] },
          { name: 'lastName', label: 'profile.lastName', validators: [Validators.required] },
          { name: 'email', label: 'auth.email', type: 'email', validators: [Validators.required, Validators.email], wide: true },
          { name: 'phone', label: 'profile.phone' },
          ...(await this.departmentField(null)),
          ...roleField,
        ],
        save: async (v) => {
          const body = { ...v, roleIds: v['roleIds'] ?? [], departmentId: v['departmentId'] || undefined };
          sent = (await firstValueFrom(this.http.post<{ invitationSent: boolean }>('/api/v1/users', body))).invitationSent;
        },
      });
      if (!saved) return;
      this.notify.success(sent ? 'users.invited' : 'users.inviteFailed');
      this.list.reload();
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

  async roles(u: User): Promise<void> {
    await this.guarded(async () => {
      const saved = await this.form({
        title: 'users.roles',
        fields: [await this.roleField(u.roles.map((r) => r.id))],
        save: (v) => firstValueFrom(this.http.put(`/api/v1/users/${u.id}/roles`, v)),
      });
      if (saved) this.list.reload();
    });
  }

  overrides(u: User): void {
    this.dialog.open(OverridesDialog, { data: u, width: '640px', maxWidth: '95vw' });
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

  private async roleField(selected: string[]): Promise<Field> {
    const roles = await firstValueFrom(this.http.get<Role[]>('/api/v1/roles'));
    return {
      name: 'roleIds', label: 'users.roles', type: 'multiselect', value: selected, wide: true,
      options: roles.filter((r) => r.scope === 'COMPANY').map((r) => ({ value: r.id, label: r.name })),
    };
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
