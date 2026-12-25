import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Catalog, Role } from '../core/models';
import { NotifyService } from '../core/notify.service';
import { UI } from '../shared/material';
import { confirmer } from '../shared/ui';

const COMPANY_ONLY = ['company', 'departments', 'users', 'roles', 'permissions', 'audit'];

interface RoleDialogData { role: Role | null; copy: boolean; catalog: Catalog }

@Component({
  imports: [...UI],
  template: `
    <h2 mat-dialog-title>{{ (readonly ? 'roles.view' : data.role && !data.copy ? 'common.edit' : 'roles.new') | translate }}</h2>
    <mat-dialog-content>
      <form [formGroup]="form" class="form-grid">
        <mat-form-field><mat-label>{{ 'common.name' | translate }}</mat-label><input matInput formControlName="name" /></mat-form-field>
        <mat-form-field><mat-label>{{ 'roles.scope' | translate }}</mat-label>
          <mat-select formControlName="scope">
            <mat-option value="COMPANY">{{ 'roles.scope_COMPANY' | translate }}</mat-option>
            <mat-option value="PROJECT">{{ 'roles.scope_PROJECT' | translate }}</mat-option>
          </mat-select></mat-form-field>
        <mat-form-field class="col-span-full"><mat-label>{{ 'roles.description' | translate }}</mat-label><input matInput formControlName="description" /></mat-form-field>
      </form>
      <div class="table-scroll">
        <table class="matrix">
          <thead><tr><th scope="col">{{ 'roles.module' | translate }}</th>
            @for (a of data.catalog.actions; track a) { <th scope="col">{{ 'actions.' + a | translate }}</th> }</tr></thead>
          <tbody>
            @for (m of modules(); track m) {
              <tr><th scope="row">{{ 'modules.' + m | translate }}</th>
                @for (a of data.catalog.actions; track a) {
                  <td><mat-checkbox [checked]="selected().has(m + '.' + a)" [disabled]="!grantable(m + '.' + a)" (change)="toggle(m + '.' + a)"
                    [aria-label]="('modules.' + m | translate) + ' ' + ('actions.' + a | translate)" /></td>
                }</tr>
            }
          </tbody>
        </table>
      </div>
      <h3 class="section mt-4">{{ 'roles.other' | translate }}</h3>
      @for (p of extras; track p) {
        <mat-checkbox class="me-4" [checked]="selected().has(p)" [disabled]="!grantable(p)" (change)="toggle(p)">{{ 'actions.' + p.split('.')[1] | translate }}</mat-checkbox>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>{{ (readonly ? 'common.close' : 'common.cancel') | translate }}</button>
      @if (!readonly) { <button mat-flat-button type="button" (click)="save()">{{ 'common.save' | translate }}</button> }
    </mat-dialog-actions>`,
})
export class RoleDialog {
  readonly data = inject<RoleDialogData>(MAT_DIALOG_DATA);
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly ref = inject(MatDialogRef<RoleDialog, boolean>);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly editing = !!this.data.role && !this.data.copy;
  readonly readonly = this.editing && (this.data.role!.isSystem || !this.auth.can('roles.manage'));

  readonly form = this.fb.group({
    name: [this.data.copy ? `${this.data.role!.name} (2)` : this.data.role?.name ?? '', [Validators.required, Validators.minLength(2)]],
    scope: this.fb.control<'COMPANY' | 'PROJECT'>({ value: this.data.role?.scope ?? 'PROJECT', disabled: this.editing }),
    description: [this.data.role?.description ?? ''],
  });
  private readonly scope = signal(this.form.controls.scope.value);
  readonly selected = signal(new Set(this.data.role?.permissions ?? []));
  readonly modules = computed(() => this.data.catalog.modules.filter((m) => this.scope() === 'COMPANY' || !COMPANY_ONLY.includes(m)));
  readonly extras = this.data.catalog.permissions.filter((p) => !this.data.catalog.actions.includes(p.split('.')[1]!));

  constructor() {
    this.form.controls.scope.valueChanges.subscribe((v) => this.scope.set(v));
    if (this.readonly) this.form.disable();
  }

  grantable(p: string): boolean {
    return !this.readonly && this.auth.can(p);
  }

  toggle(p: string): void {
    this.selected.update((set) => {
      const next = new Set(set);
      if (!next.delete(p)) next.add(p);
      return next;
    });
  }

  async save(): Promise<void> {
    if (this.form.invalid) return this.form.markAllAsTouched();
    const { name, scope, description } = this.form.getRawValue();
    const permissions = [...this.selected()].filter((p) => (scope === 'COMPANY' || !COMPANY_ONLY.includes(p.split('.')[0]!)) && this.auth.can(p));
    try {
      await firstValueFrom(
        this.editing
          ? this.http.patch(`/api/v1/roles/${this.data.role!.id}`, { name, description, permissions })
          : this.http.post('/api/v1/roles', { name, scope, description, permissions }),
      );
      this.notify.success();
      this.ref.close(true);
    } catch (e) {
      this.notify.error(e);
    }
  }
}

@Component({
  imports: [...UI],
  template: `
    <app-page-header [heading]="'nav.roles' | translate">
      @if (auth.can('roles.manage')) {
        <button mat-flat-button type="button" (click)="open(null)" [disabled]="!catalog"><mat-icon>add</mat-icon>{{ 'roles.new' | translate }}</button>
      }
    </app-page-header>
    <mat-card appearance="outlined">
      @for (r of roles(); track r.id) {
        <div class="row px-4">
          <span class="icon-tile"><mat-icon aria-hidden="true">{{ r.isSystem ? 'verified_user' : 'tune' }}</mat-icon></span>
          <div class="min-w-0 flex-1"><div class="row-title">{{ r.name }}</div><div class="muted text-sm">{{ r.description }}</div></div>
          <span class="badge">{{ 'roles.scope_' + r.scope | translate }}</span>
          <span class="badge">{{ (r.isSystem ? 'roles.system' : 'roles.custom') | translate }}</span>
          <span class="muted flex w-12 items-center gap-1 text-sm" [matTooltip]="'roles.assignments' | translate"><mat-icon class="scale-75" aria-hidden="true">group</mat-icon>{{ r.assignments }}</span>
          <button mat-icon-button type="button" (click)="open(r)" [attr.aria-label]="'roles.view' | translate"><mat-icon>{{ r.isSystem ? 'visibility' : 'edit' }}</mat-icon></button>
          @if (auth.can('roles.manage')) {
            <button mat-icon-button type="button" (click)="open(r, true)" [attr.aria-label]="'roles.copy' | translate"><mat-icon>content_copy</mat-icon></button>
            @if (!r.isSystem) { <button mat-icon-button type="button" (click)="remove(r)" [attr.aria-label]="'common.delete' | translate"><mat-icon>delete</mat-icon></button> }
          }
        </div>
      }
      <app-state [loading]="loading()" [error]="error()" [empty]="!roles().length" (retry)="load()" />
    </mat-card>`,
})
export class RolesPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  private readonly confirm = confirmer();
  readonly roles = signal<Role[]>([]);
  readonly loading = signal(true);
  readonly error = signal<unknown>(null);
  catalog: Catalog | null = null;

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.catalog = await firstValueFrom(this.http.get<Catalog>('/api/v1/permissions'));
      this.roles.set(await firstValueFrom(this.http.get<Role[]>('/api/v1/roles')));
    } catch (e) {
      this.error.set(e);
    }
    this.loading.set(false);
  }

  open(role: Role | null, copy = false): void {
    if (!this.catalog) return;
    this.dialog
      .open(RoleDialog, { data: { role, copy, catalog: this.catalog }, width: '1100px', maxWidth: '96vw' })
      .afterClosed()
      .subscribe((saved) => saved && void this.load());
  }

  async remove(role: Role): Promise<void> {
    if (!(await this.confirm('common.delete'))) return;
    try {
      await firstValueFrom(this.http.delete(`/api/v1/roles/${role.id}`));
      await this.load();
    } catch (e) {
      this.notify.error(e);
    }
  }
}
