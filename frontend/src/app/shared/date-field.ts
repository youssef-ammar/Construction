import { ChangeDetectionStrategy, Component, effect, forwardRef, inject, input, output, untracked, viewChild } from '@angular/core';
import { ControlValueAccessor, FormControl, NG_VALUE_ACCESSOR, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { DateAdapter, ErrorStateMatcher, MAT_DATE_FORMATS, MatDateFormats, NativeDateAdapter } from '@angular/material/core';
import { MatDatepicker, MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { TranslatePipe } from '@ngx-translate/core';
import { LanguageService } from '../core/language.service';

const LOCALES: Record<string, string> = { fr: 'fr-FR', en: 'en-GB', ar: 'ar-TN' };

/** Weeks start on Monday here, whatever the language. */
class MondayAdapter extends NativeDateAdapter {
  override getFirstDayOfWeek(): number {
    return 1;
  }
}

function formats(): MatDateFormats {
  const field = inject(forwardRef(() => DateField));
  return {
    parse: { dateInput: null },
    display: {
      get dateInput(): Intl.DateTimeFormatOptions {
        return field.month() ? { month: 'long', year: 'numeric' } : { day: 'numeric', month: 'short', year: 'numeric' };
      },
      monthYearLabel: { month: 'short', year: 'numeric' },
      dateA11yLabel: { day: 'numeric', month: 'long', year: 'numeric' },
      monthYearA11yLabel: { month: 'long', year: 'numeric' },
    },
  };
}

/** The calendar's usual header, with one tap to get to today. */
@Component({
  imports: [MatButtonModule, MatDatepickerModule, TranslatePipe],
  host: { class: 'block pb-2' },
  template: `
    <mat-calendar-header />
    <div class="px-2"><button mat-stroked-button type="button" class="w-full" (click)="field.pickToday()">{{ (field.month() ? 'common.thisMonth' : 'common.today') | translate }}</button></div>`,
})
export class CalendarHeader {
  readonly field = inject(forwardRef(() => DateField));
}

/**
 * Every date in the app is picked here. The value is the text the server speaks:
 * `YYYY-MM-DD`, or `YYYY-MM` for a month, and '' for none.
 */
@Component({
  selector: 'app-date',
  imports: [ReactiveFormsModule, MatButtonModule, MatDatepickerModule, MatFormFieldModule, MatIconModule, MatInputModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.Eager,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => DateField), multi: true },
    { provide: DateAdapter, useClass: MondayAdapter },
    { provide: MAT_DATE_FORMATS, useFactory: formats },
  ],
  host: { class: 'block' },
  template: `
    <mat-form-field class="w-full cursor-pointer" subscriptSizing="dynamic" (click)="open($event)">
      <mat-label>{{ label() | translate }}</mat-label>
      <input matInput readonly class="cursor-pointer" [matDatepicker]="picker" [formControl]="inner" [required]="required()" [errorStateMatcher]="matcher"
        [min]="date(min())" [max]="date(max())" (keydown.enter)="$event.preventDefault(); picker.open()" (dateChange)="emit()" />
      @if (clearable() && !required() && inner.value) {
        <button matSuffix mat-icon-button type="button" (click)="clear()" [attr.aria-label]="'common.clear' | translate"><mat-icon>close</mat-icon></button>
      }
      <mat-datepicker-toggle matSuffix [for]="picker" />
      <mat-datepicker #picker [touchUi]="phone" [startView]="month() ? 'year' : 'month'" [calendarHeaderComponent]="header" (monthSelected)="pickMonth($event)" />
      <mat-error>{{ 'common.required' | translate }}</mat-error>
    </mat-form-field>`,
})
export class DateField implements ControlValueAccessor {
  readonly label = input.required<string>();
  /** For use without a form. */
  readonly value = input<string>();
  readonly min = input<string>();
  readonly max = input<string>();
  readonly month = input(false);
  readonly clearable = input(true);
  readonly required = input(false);
  readonly invalid = input(false);
  readonly valueChange = output<string>();

  readonly header = CalendarHeader;
  /** A phone gets the large calendar in the middle of the screen. */
  readonly phone = globalThis.matchMedia?.('(max-width: 640px)').matches ?? false;
  readonly inner = new FormControl<Date | null>(null);
  readonly matcher: ErrorStateMatcher = { isErrorState: () => this.invalid() };
  private readonly picker = viewChild.required<MatDatepicker<Date>>('picker');
  private changed: (value: string) => void = () => {};
  private touched: () => void = () => {};

  constructor() {
    const adapter = inject<DateAdapter<Date>>(DateAdapter);
    const language = inject(LanguageService);
    effect(() => {
      const locale = LOCALES[language.current()] ?? 'fr-FR';
      untracked(() => adapter.setLocale(locale));
    });
    effect(() => {
      const value = this.value();
      if (value !== undefined) untracked(() => this.writeValue(value));
    });
  }

  date(text: string | undefined): Date | null {
    if (!text) return null;
    const [y, m, d = 1] = text.split('-').map(Number);
    return new Date(y!, m! - 1, d);
  }

  private text(date: Date | null): string {
    if (!date) return '';
    const two = (n: number) => String(n).padStart(2, '0');
    const month = `${date.getFullYear()}-${two(date.getMonth() + 1)}`;
    return this.month() ? month : `${month}-${two(date.getDate())}`;
  }

  emit(): void {
    const value = this.text(this.inner.value);
    this.changed(value);
    this.touched();
    this.valueChange.emit(value);
  }

  private choose(date: Date | null): void {
    this.inner.setValue(date);
    this.emit();
  }

  /** A tap anywhere on the box opens the calendar, its label included. */
  open(event: Event): void {
    if (!(event.target as Element).closest('button') && !this.inner.disabled) this.picker().open();
  }

  clear(): void {
    this.choose(null);
  }

  pickToday(): void {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const min = this.date(this.min());
    const max = this.date(this.max());
    if ((min && today < min) || (max && today > max)) return;
    this.choose(today);
    this.picker().close();
  }

  /** A month is the whole answer when only a month is asked for. */
  pickMonth(date: Date): void {
    if (!this.month()) return;
    this.choose(date);
    this.picker().close();
  }

  writeValue(value: string | null): void {
    this.inner.setValue(this.date(value ?? ''), { emitEvent: false });
  }

  registerOnChange(fn: (value: string) => void): void {
    this.changed = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.touched = fn;
  }

  setDisabledState(disabled: boolean): void {
    if (disabled) this.inner.disable({ emitEvent: false });
    else this.inner.enable({ emitEvent: false });
  }
}
