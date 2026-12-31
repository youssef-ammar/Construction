import { Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ValidatorFn, Validators } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { NotifyService } from '../core/notify.service';
import { DateField } from './date-field';
import { UI } from './material';

export interface Field {
  name: string;
  label: string;
  type?: 'text' | 'email' | 'date' | 'number' | 'textarea' | 'select' | 'multiselect';
  value?: string | string[] | null;
  /** `label` is shown as is; `labelKey` is translated. */
  options?: { value: string; label?: string; labelKey?: string }[];
  validators?: ValidatorFn[];
  /** For a select: a button that creates a missing option, which is then chosen. */
  add?: { label: string; run: () => Promise<{ value: string; label: string } | null> };
  wide?: boolean;
  /** Shown only while this says so, given what is in the form. */
  showIf?: (value: Record<string, string | string[]>) => boolean;
  /** Options that follow another field, in place of `options`. */
  optionsFor?: (value: Record<string, string | string[]>) => NonNullable<Field['options']>;
}

export interface FormSpec {
  title: string;
  fields: Field[];
  /** Runs while the dialog is open, so a server error keeps the user's input. */
  save: (value: Record<string, string | string[]>) => Promise<unknown>;
}

@Component({
  imports: [...UI, DateField],
  template: `
    <h2 mat-dialog-title>{{ spec.title | translate }}</h2>
    <form [formGroup]="form" (ngSubmit)="submit()">
      <mat-dialog-content>
        <div class="form-grid">
          @for (f of spec.fields; track f.name) {
            @if (!f.showIf || f.showIf(form.getRawValue())) {
            @if (f.type === 'date') {
              <app-date [class.col-span-full]="f.wide" [label]="f.label" [formControlName]="f.name" [required]="needed(f)" [invalid]="wrong(f)" />
            } @else {
            <mat-form-field [class.col-span-full]="f.wide">
              <mat-label>{{ f.label | translate }}</mat-label>
              @if (f.add; as add) {
                <button matSuffix mat-icon-button type="button" (click)="create(f, $event)" [attr.aria-label]="add.label | translate" [matTooltip]="add.label | translate"><mat-icon>add_circle</mat-icon></button>
              }
              @switch (f.type) {
                @case ('textarea') { <textarea matInput rows="3" [formControlName]="f.name"></textarea> }
                @case ('select') {
                  <mat-select [formControlName]="f.name">
                    @for (o of options(f); track o.value) { <mat-option [value]="o.value">{{ o.labelKey ? (o.labelKey | translate) : o.label }}</mat-option> }
                  </mat-select>
                }
                @case ('multiselect') {
                  <mat-select multiple [formControlName]="f.name">
                    @for (o of f.options; track o.value) { <mat-option [value]="o.value">{{ o.labelKey ? (o.labelKey | translate) : o.label }}</mat-option> }
                  </mat-select>
                }
                @default { <input matInput [type]="f.type ?? 'text'" [formControlName]="f.name" /> }
              }
              <mat-error>{{ (form.controls[f.name]?.hasError('required') ? 'common.required' : 'common.invalid') | translate }}</mat-error>
            </mat-form-field>
            }
            }
          }
        </div>
        @if (error()) { <p class="error-text" role="alert">{{ error() }}</p> }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button type="button" mat-dialog-close>{{ 'common.cancel' | translate }}</button>
        <button mat-flat-button type="submit" [disabled]="busy()">{{ 'common.save' | translate }}</button>
      </mat-dialog-actions>
    </form>`,
})
export class FormDialog {
  readonly spec = inject<FormSpec>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<FormDialog, boolean>);
  private readonly notify = inject(NotifyService);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly form = new FormGroup<Record<string, FormControl<string | string[]>>>(
    Object.fromEntries(
      this.spec.fields.map((f) => [
        f.name,
        new FormControl<string | string[]>((f.value === '•••' ? '' : f.value) ?? (f.type === 'multiselect' ? [] : ''), { nonNullable: true, validators: f.validators ?? [] }),
      ]),
    ),
  );

  /** Options created while the dialog is open, by field. */
  private readonly created = signal<Record<string, { value: string; label: string; labelKey?: string }[]>>({});

  needed(f: Field): boolean {
    return this.form.controls[f.name]!.hasValidator(Validators.required);
  }

  wrong(f: Field): boolean {
    const control = this.form.controls[f.name]!;
    return control.touched && control.invalid;
  }

  options(f: Field): NonNullable<Field['options']> {
    return [...(f.optionsFor?.(this.form.getRawValue()) ?? f.options ?? []), ...(this.created()[f.name] ?? [])];
  }

  async create(f: Field, event: Event): Promise<void> {
    event.stopPropagation(); // the button sits inside the select, which would open
    const option = await f.add!.run();
    if (!option) return;
    if (!this.options(f).some((o) => o.value === option.value)) this.created.update((all) => ({ ...all, [f.name]: [...(all[f.name] ?? []), option] }));
    this.form.controls[f.name]!.setValue(option.value);
  }

  async submit(): Promise<void> {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.spec.save(this.form.getRawValue());
      this.ref.close(true);
    } catch (e) {
      this.error.set(this.notify.message(e));
    } finally {
      this.busy.set(false);
    }
  }
}

/** Resolves true when the form was saved. */
export function formOpener(): (spec: FormSpec) => Promise<boolean> {
  const dialog = inject(MatDialog);
  return async (spec) =>
    !!(await firstValueFrom(dialog.open(FormDialog, { data: spec, width: '640px', maxWidth: '95vw' }).afterClosed()));
}
