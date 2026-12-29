import { PagedList } from '../shared/paged-list';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, OnChanges, OnInit, inject, input, signal } from '@angular/core';
import { FormArray, FormBuilder, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { NotifyService } from '../core/notify.service';
import { LINE_KINDS, Plan, Report, ReportSummary } from '../core/operations';
import { Column, DataTable, Fetched, Paged, actor, downloader } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';

const TEXT_FIELDS = [
  ['workPerformed', 'report.performed'], ['delays', 'report.delays'], ['problems', 'report.problems'],
  ['safetyIncidents', 'report.safety'], ['comments', 'report.comments'],
] as const;

@Component({
  selector: 'app-reports',
  imports: [...UI, DataTable, Paged, RouterLink],
  template: `
    @if (auth.can('daily_reports.create', projectId())) {
      <div class="mb-4 flex justify-end"><a mat-flat-button [routerLink]="['/projects', projectId(), 'reports', 'new']"><mat-icon>add</mat-icon>{{ 'report.new' | translate }}</a></div>
    }
    <app-paged [list]="reports"><app-table [rows]="reports.items()" [columns]="columns" /></app-paged>`,
})
export class ReportsView implements OnInit {
  readonly projectId = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly translate = inject(TranslateService);
  readonly reports = new PagedList<ReportSummary>(() => `/api/v1/projects/${this.projectId()}/reports`);
  readonly columns: Column<ReportSummary>[] = [
    { label: 'report.date', value: (r) => r.reportDate, link: (r) => ['/projects', this.projectId(), 'reports', r.id] },
    { label: 'report.site', value: (r) => r.site },
    { label: 'common.status', value: (r) => this.translate.instant(`sheetStatus.${r.status}`) as string, badge: (r) => r.status },
    { label: 'report.author', value: (r) => r.author },
    { label: 'report.workers', value: (r) => r.workersPresent },
  ];

  ngOnInit(): void {
    this.reports.reload();
  }
}

@Component({
  imports: [...UI, RouterLink, DatePipe],
  template: `
    <app-page-header [heading]="(reportId() === 'new' ? 'report.new' : 'approvalType.daily_report') | translate">
      <a mat-button [routerLink]="['/projects', id(), 'reports']">{{ 'projects.reports' | translate }}</a>
      @if (report(); as r) {
        <span class="badge" [attr.data-status]="r.status">{{ 'sheetStatus.' + r.status | translate }}</span>
        @if (can('daily_reports.export')) { <a mat-stroked-button [routerLink]="['/print', id(), r.id]">{{ 'report.export' | translate }}</a> }
      }
    </app-page-header>
    <app-state [loading]="loading()" [error]="error()" (retry)="load()" />

    @if (!loading() && !error()) {
      @if (report()?.rejectionReason; as reason) { <p class="notice" role="alert"><mat-icon aria-hidden="true">error</mat-icon>{{ 'report.rejected' | translate }}: {{ reason }}</p> }
      <mat-card appearance="outlined" class="p-5">
        <!-- What a supervisor fills in every day comes first; the rest is under "More details". -->
        <form [formGroup]="form" class="form-grid">
          <mat-form-field><mat-label>{{ 'report.date' | translate }}</mat-label><input matInput type="date" formControlName="reportDate" /></mat-form-field>
          <mat-form-field><mat-label>{{ 'report.workers' | translate }}</mat-label><input matInput type="number" min="0" formControlName="workersPresent" /></mat-form-field>
          <mat-form-field class="col-span-full"><mat-label>{{ 'report.performed' | translate }}</mat-label><textarea matInput rows="3" formControlName="workPerformed"></textarea></mat-form-field>
          <mat-form-field class="col-span-full"><mat-label>{{ 'report.problems' | translate }}</mat-label><textarea matInput rows="3" formControlName="problems"></textarea></mat-form-field>
          <mat-form-field class="col-span-full"><mat-label>{{ 'report.safety' | translate }}</mat-label><textarea matInput rows="3" formControlName="safetyIncidents"></textarea></mat-form-field>
        </form>

        <h2 class="section mt-4">{{ 'report.photos' | translate }}</h2>
        @if (report(); as r) {
          @for (a of r.attachments; track a.id) {
            <div class="row"><span class="flex-1 truncate">{{ a.name }}</span>
              <button mat-icon-button type="button" (click)="download(url() + '/' + r.id + '/attachments/' + a.id, a.name)" [attr.aria-label]="'common.download' | translate"><mat-icon>download</mat-icon></button></div>
          }
          @if (editable()) {
            <button mat-button type="button" (click)="file.click()">{{ 'common.upload' | translate }}</button>
            <input #file type="file" accept="image/*,video/mp4,.pdf,.docx,.xlsx" capture="environment" hidden (change)="upload(file)" />
          }
        } @else { <p class="muted">{{ 'report.saveFirst' | translate }}</p> }

        <details class="more" [open]="!editable() || hasMore() || lines.invalid || form.controls.workingHours.invalid">
          <summary>{{ 'report.more' | translate }}</summary>
          <form [formGroup]="form" class="form-grid">
            <mat-form-field><mat-label>{{ 'report.site' | translate }}</mat-label>
              <mat-select formControlName="siteId"><mat-option value="">{{ 'common.none' | translate }}</mat-option>
                @for (s of sites(); track s.id) { <mat-option [value]="s.id">{{ s.name }}</mat-option> }</mat-select></mat-form-field>
            <mat-form-field><mat-label>{{ 'report.weather' | translate }}</mat-label><input matInput formControlName="weather" /></mat-form-field>
            <mat-form-field><mat-label>{{ 'report.hours' | translate }}</mat-label><input matInput type="number" min="0" max="24" step="0.5" formControlName="workingHours" /></mat-form-field>
            <div class="self-center">
              @if (editable()) { <button mat-button type="button" (click)="locate()"><mat-icon>my_location</mat-icon>{{ 'report.location' | translate }}</button> }
              @if (form.controls.latitude.value !== null) { <span class="muted text-sm" dir="ltr">{{ form.controls.latitude.value }}, {{ form.controls.longitude.value }}</span> }
            </div>
            <mat-form-field class="col-span-full"><mat-label>{{ 'report.delays' | translate }}</mat-label><textarea matInput rows="3" formControlName="delays"></textarea></mat-form-field>
            <mat-form-field class="col-span-full"><mat-label>{{ 'report.comments' | translate }}</mat-label><textarea matInput rows="3" formControlName="comments"></textarea></mat-form-field>
          </form>

        <h2 class="section">{{ 'report.lines' | translate }}</h2>
        @for (line of lines.controls; track line) {
          <form [formGroup]="line" class="line-grid">
            <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'report.kind' | translate }}</mat-label>
              <mat-select formControlName="kind">@for (k of kinds; track k) { <mat-option [value]="k">{{ 'lineKind.' + k | translate }}</mat-option> }</mat-select></mat-form-field>
            <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'report.item' | translate }}</mat-label><input matInput formControlName="description" /></mat-form-field>
            <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'report.quantity' | translate }}</mat-label><input matInput type="number" min="0" formControlName="quantity" /></mat-form-field>
            <div class="flex items-center gap-1">
              <mat-form-field subscriptSizing="dynamic" class="flex-1"><mat-label>{{ 'report.unit' | translate }}</mat-label><input matInput formControlName="unit" /></mat-form-field>
              @if (editable()) { <button mat-icon-button type="button" (click)="lines.removeAt($index)" [attr.aria-label]="'common.remove' | translate"><mat-icon>close</mat-icon></button> }
            </div>
          </form>
        }
        @if (editable()) { <button mat-button type="button" (click)="addLine()">{{ 'report.addLine' | translate }}</button> }
        </details>

        <div class="mt-4 flex flex-wrap gap-2">
          @if (editable()) {
            <button mat-flat-button type="button" (click)="save()" [disabled]="busy() || form.invalid || lines.invalid">{{ 'common.save' | translate }}</button>
            @if (report()) { <button mat-stroked-button type="button" (click)="submit()" [disabled]="busy()">{{ 'common.submit' | translate }}</button> }
          }
          @if (report(); as r) {
            @if (r.status === 'SUBMITTED' && !r.mine) {
              @if (can('daily_reports.approve')) { <button mat-flat-button type="button" (click)="approve()">{{ 'common.approve' | translate }}</button> }
              @if (can('daily_reports.reject')) { <button mat-stroked-button type="button" (click)="reject()">{{ 'common.reject' | translate }}</button> }
            }
          }
        </div>
      </mat-card>

      @if (report()?.history; as history) {
        <mat-card appearance="outlined" class="mt-4 p-5">
          <h2 class="section">{{ 'common.history' | translate }}</h2>
          @for (h of history; track h.id) {
            <div class="row text-sm"><span dir="ltr">{{ h.action }}</span><span class="flex-1">{{ $any(h.after)?.reason }}</span><span>{{ h.by }}</span><span class="muted">{{ h.at | date: 'short' }}</span></div>
          }
        </mat-card>
      }
    }`,
})
export class ReportPage implements OnChanges {
  readonly id = input.required<string>();
  readonly reportId = input<string>('new');
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly notify = inject(NotifyService);
  private readonly dialog = formOpener();
  private readonly act = actor();
  private readonly fb = inject(FormBuilder);
  readonly download = downloader();
  readonly kinds = LINE_KINDS;
  readonly report = signal<Report | null>(null);
  readonly sites = signal<Plan['sites']>([]);
  readonly loading = signal(true);
  readonly error = signal<unknown>(null);
  readonly busy = signal(false);
  /** Sent with the create request, so a retry after a lost connection cannot duplicate the report. */
  private readonly clientKey = crypto.randomUUID();

  readonly form = this.fb.group({
    reportDate: this.fb.nonNullable.control(new Date().toISOString().slice(0, 10), Validators.required),
    siteId: this.fb.nonNullable.control(''), weather: this.fb.nonNullable.control(''),
    workersPresent: this.fb.nonNullable.control(0, [Validators.required, Validators.min(0)]),
    workingHours: this.fb.nonNullable.control(8, [Validators.required, Validators.min(0), Validators.max(24)]),
    workPerformed: this.fb.nonNullable.control(''), delays: this.fb.nonNullable.control(''), problems: this.fb.nonNullable.control(''),
    safetyIncidents: this.fb.nonNullable.control(''), comments: this.fb.nonNullable.control(''),
    latitude: this.fb.control<number | null>(null), longitude: this.fb.control<number | null>(null),
  });
  readonly lines = new FormArray<ReturnType<ReportPage['lineGroup']>>([]);

  /** The router reuses this page when a first save turns "new" into an id, so react to the inputs. */
  ngOnChanges(): void {
    void this.load();
  }

  /** A saved report that already says something under "More details" shows it. */
  hasMore(): boolean {
    const r = this.report();
    return !!r && !!(r.siteId || r.weather || r.delays || r.comments || r.lines.length || r.latitude !== null);
  }

  url = () => `/api/v1/projects/${this.id()}/reports`;
  can = (p: string) => this.auth.can(p, this.id());

  editable(): boolean {
    const r = this.report();
    if (!r) return this.can('daily_reports.create');
    return (r.status === 'DRAFT' || r.status === 'REJECTED') && (r.mine ? this.can('daily_reports.create') : this.can('daily_reports.manage'));
  }

  async load(): Promise<void> {
    this.error.set(null);
    try {
      this.sites.set((await firstValueFrom(this.http.get<Plan>(`/api/v1/projects/${this.id()}/plan`))).sites);
      if (this.reportId() !== 'new') this.show(await firstValueFrom(this.http.get<Report>(`${this.url()}/${this.reportId()}`)));
      else if (!this.can('daily_reports.create')) this.form.disable();
    } catch (e) {
      this.error.set(e);
    }
    this.loading.set(false);
  }

  addLine(line?: Report['lines'][number]): void {
    this.lines.push(this.lineGroup(line));
  }

  locate(): void {
    navigator.geolocation.getCurrentPosition(
      (p) => this.form.patchValue({ latitude: +p.coords.latitude.toFixed(6), longitude: +p.coords.longitude.toFixed(6) }),
      () => this.notify.success('report.noLocation'),
    );
  }

  async save(): Promise<boolean> {
    const current = this.report();
    const value = this.form.getRawValue();
    const body = { ...value, siteId: value.siteId || null, lines: this.lines.getRawValue() };
    this.busy.set(true);
    let createdId = '';
    const ok = await this.act(async () => {
      if (current) await firstValueFrom(this.http.patch(`${this.url()}/${current.id}`, { ...body, version: current.version }));
      else createdId = (await firstValueFrom(this.http.post<{ id: string }>(this.url(), { ...body, clientKey: this.clientKey }))).id;
    });
    this.busy.set(false);
    if (!ok) return false;
    if (createdId) await this.router.navigate(['/projects', this.id(), 'reports', createdId], { replaceUrl: true });
    else await this.load();
    return true;
  }

  /** Saves what is on screen first, so the approver sees what the author sees. */
  async submit(): Promise<void> {
    const report = this.report()!;
    if (!(await this.save())) return;
    await this.act(() => firstValueFrom(this.http.post(`${this.url()}/${report.id}/submit`, {})), () => this.load());
  }

  async approve(): Promise<void> {
    await this.act(() => firstValueFrom(this.http.post(`${this.url()}/${this.report()!.id}/decision`, { approve: true })), () => this.load());
  }

  async reject(): Promise<void> {
    const saved = await this.dialog({
      title: 'common.reject',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: [Validators.required], wide: true }],
      save: (v) => firstValueFrom(this.http.post(`${this.url()}/${this.report()!.id}/decision`, { approve: false, ...v })),
    });
    if (saved) await this.load();
  }

  async upload(element: HTMLInputElement): Promise<void> {
    const file = element.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    element.value = '';
    // Only the file list is refreshed, so unsaved edits in the form survive.
    await this.act(async () => {
      await firstValueFrom(this.http.post(`${this.url()}/${this.report()!.id}/attachments`, body));
      const fresh = await firstValueFrom(this.http.get<Report>(`${this.url()}/${this.report()!.id}`));
      this.report.update((r) => r && { ...r, attachments: fresh.attachments });
    });
  }

  private show(r: Report): void {
    this.report.set(r);
    this.form.enable();
    this.form.patchValue({
      ...r, siteId: r.siteId ?? '', weather: r.weather ?? '', workPerformed: r.workPerformed ?? '', delays: r.delays ?? '',
      problems: r.problems ?? '', safetyIncidents: r.safetyIncidents ?? '', comments: r.comments ?? '',
    });
    this.lines.clear();
    r.lines.forEach((l) => this.addLine(l));
    if (!this.editable()) {
      this.form.disable();
      this.lines.disable();
    }
  }

  private lineGroup(line?: Report['lines'][number]) {
    return this.fb.group({
      kind: this.fb.nonNullable.control(line?.kind ?? 'WORK'),
      description: this.fb.nonNullable.control(line?.description ?? '', Validators.required),
      quantity: this.fb.control<number | null>(line?.quantity ?? null),
      unit: this.fb.nonNullable.control(line?.unit ?? ''),
    });
  }
}

/** A clean sheet for the browser's "Save as PDF", which shapes Arabic correctly. */
@Component({
  imports: [...UI, RouterLink],
  template: `
    <main class="mx-auto max-w-3xl p-4 md:p-8">
      <div class="no-print mb-4 flex gap-2">
        <a mat-button [routerLink]="['/projects', id(), 'reports', reportId()]">{{ 'common.close' | translate }}</a>
        <button mat-flat-button type="button" (click)="print()" [disabled]="!data.data()">{{ 'report.print' | translate }}</button>
      </div>
      <app-state [loading]="data.loading()" [error]="data.error()" (retry)="data.load()" />
      @if (data.data(); as r) {
        <mat-card appearance="outlined" class="sheet p-8">
        <h1 class="m-0 text-2xl font-bold">{{ r.company }}</h1>
        <p class="m-0">{{ r.project }}</p>
        <p>{{ 'report.date' | translate }}: {{ r.reportDate }} @if (r.site) { · {{ r.site }} } · {{ 'sheetStatus.' + r.status | translate }}</p>
        <dl class="details">
          <div><dt>{{ 'report.author' | translate }}</dt><dd>{{ r.author }}</dd></div>
          <div><dt>{{ 'report.approvedBy' | translate }}</dt><dd>{{ r.decidedBy ?? '—' }}</dd></div>
          <div><dt>{{ 'report.weather' | translate }}</dt><dd>{{ r.weather || '—' }}</dd></div>
          <div><dt>{{ 'report.workers' | translate }}</dt><dd>{{ r.workersPresent }}</dd></div>
          <div><dt>{{ 'report.hours' | translate }}</dt><dd>{{ r.workingHours }}</dd></div>
        </dl>
        @for (f of textFields; track f[0]) { @if (r[f[0]]) { <h2 class="section mt-4">{{ f[1] | translate }}</h2><p class="whitespace-pre-line">{{ r[f[0]] }}</p> } }
        @if (r.lines.length) {
          <table class="data mt-4"><tbody>
            @for (l of r.lines; track $index) { <tr><td>{{ 'lineKind.' + l.kind | translate }}</td><td>{{ l.description }}</td><td>{{ l.quantity }} {{ l.unit }}</td></tr> }
          </tbody></table>
        }
        @if (r.attachments.length) { <p class="muted mt-4">{{ 'common.attachments' | translate }}: {{ fileNames(r) }}</p> }
        </mat-card>
      }
    </main>`,
})
export class ReportPrintPage implements OnInit {
  readonly id = input.required<string>();
  readonly reportId = input.required<string>();
  readonly textFields = TEXT_FIELDS;
  readonly data = new Fetched<Report>(() => `/api/v1/projects/${this.id()}/reports/${this.reportId()}/export`);

  ngOnInit(): void {
    void this.data.load();
  }

  fileNames(r: Report): string {
    return r.attachments.map((a) => a.name).join(', ');
  }

  print(): void {
    window.print();
  }
}
