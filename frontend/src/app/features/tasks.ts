import { MatSliderModule } from '@angular/material/slider';
import { CdkDrag, CdkDragDrop, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Validators } from '@angular/forms';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MAT_DIALOG_DATA, MatDialog } from '@angular/material/dialog';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { LanguageService } from '../core/language.service';
import { PRIORITIES, TASK_NEXT, TASK_STATUSES, Task, TaskDetail, TaskOptions, TaskStatus } from '../core/operations';
import { Column, DataTable, Fetched, RowAction, actor, downloader } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';

const DAY = 86_400_000;
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Create or edit, shared by the list and the detail dialog. */
function taskEditor() {
  const http = inject(HttpClient);
  const form = formOpener();
  const auth = inject(AuthService);
  return async (projectId: string, task: Task | null, all: Task[]): Promise<boolean> => {
    const url = `/api/v1/projects/${projectId}`;
    const options = await firstValueFrom(http.get<TaskOptions>(`${url}/task-options`));
    return form({
      title: task ? 'common.edit' : 'tasks.new',
      fields: [
        { name: 'title', label: 'tasks.title', value: task?.title, validators: [Validators.required, Validators.minLength(2)], wide: true },
        { name: 'priority', label: 'tasks.priority', type: 'select', value: task?.priority ?? 'MEDIUM', options: PRIORITIES.map((p) => ({ value: p, labelKey: `priority.${p}` })) },
        { name: 'phaseId', label: 'tasks.phase', type: 'select', value: task?.phaseId ?? '',
          options: [{ value: '', labelKey: 'common.none' }, ...options.phases.map((p) => ({ value: p.id, label: p.name }))] },
        { name: 'startDate', label: 'plan.start', type: 'date', value: task?.startDate },
        { name: 'dueDate', label: 'tasks.due', type: 'date', value: task?.dueDate },
        { name: 'estimatedHours', label: 'tasks.estimated', type: 'number', value: String(task?.estimatedHours ?? 0) },
        ...(auth.can('tasks.assign', projectId)
          ? [{ name: 'assigneeIds', label: 'tasks.assignees', type: 'multiselect' as const, value: task?.assignees.map((a) => a.id) ?? [],
               options: options.users.map((u) => ({ value: u.id, label: u.name })) }]
          : []),
        { name: 'dependencyIds', label: 'tasks.dependencies', type: 'multiselect', value: task?.dependencyIds ?? [], wide: true,
          options: all.filter((t) => t.id !== task?.id).map((t) => ({ value: t.id, label: t.title })) },
        { name: 'description', label: 'tasks.description', type: 'textarea', value: task?.description, wide: true },
      ],
      save: (v) => firstValueFrom(task ? http.patch(`${url}/tasks/${task.id}`, { ...v, version: task.version }) : http.post(`${url}/tasks`, v)),
    });
  };
}

interface DialogData { projectId: string; taskId: string; all: Task[] }

@Component({
  imports: [MatSliderModule, ...UI, DatePipe],
  template: `
    @if (task.data(); as t) {
      <h2 mat-dialog-title>{{ t.title }}</h2>
      <mat-dialog-content>
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <span class="badge" [attr.data-status]="t.status">{{ 'taskStatus.' + t.status | translate }}</span>
          <span class="badge" [attr.data-status]="t.priority">{{ 'priority.' + t.priority | translate }}</span>
          @if (can('tasks.update')) {
            <button mat-stroked-button type="button" [matMenuTriggerFor]="move">{{ 'tasks.move' | translate }}</button>
            <mat-menu #move="matMenu">
              @for (s of next(t); track s) { <button mat-menu-item type="button" (click)="setState({ status: s })">{{ 'taskStatus.' + s | translate }}</button> }
            </mat-menu>
          }
          @if (can('tasks.assign')) { <button mat-stroked-button type="button" (click)="edit(t)">{{ 'common.edit' | translate }}</button> }
        </div>
        <p class="whitespace-pre-line">{{ t.description }}</p>
        <dl class="details">
          <div><dt>{{ 'tasks.assignees' | translate }}</dt><dd>{{ names(t) || '—' }}</dd></div>
          <div><dt>{{ 'tasks.due' | translate }}</dt><dd>{{ t.dueDate ?? '—' }}</dd></div>
          <div><dt>{{ 'tasks.estimated' | translate }}</dt><dd>{{ t.estimatedHours }}</dd></div>
          <div><dt>{{ 'tasks.actual' | translate }}</dt><dd>{{ t.actualHours }}</dd></div>
          <div><dt>{{ 'tasks.dependencies' | translate }}</dt><dd>{{ dependencies(t) || '—' }}</dd></div>
          <div><dt>{{ 'tasks.progress' | translate }}</dt>
            <dd class="flex items-center gap-2">
              @if (can('tasks.update')) {
                <mat-slider class="min-w-40 flex-1" min="0" max="100" step="5" discrete>
                  <input matSliderThumb [value]="t.progress" (change)="setState({ progress: +$any($event.target).value })" [attr.aria-label]="'tasks.progress' | translate" />
                </mat-slider>
              }
              {{ t.progress }}%
            </dd></div>
        </dl>

        <h3 class="section mt-4">{{ 'common.attachments' | translate }}</h3>
        @for (f of t.attachments; track f.id) {
          <div class="row"><span class="flex-1 truncate">{{ f.name }}</span>
            <button mat-icon-button type="button" (click)="download(url() + '/attachments/' + f.id, f.name)" [attr.aria-label]="'common.download' | translate"><mat-icon>download</mat-icon></button></div>
        }
        @if (can('tasks.update')) {
          <button mat-button type="button" (click)="file.click()">{{ 'common.upload' | translate }}</button>
          <input #file type="file" hidden (change)="upload(file)" />
        }

        <h3 class="section mt-4">{{ 'tasks.comments' | translate }}</h3>
        @for (c of t.comments; track c.id) {
          <div class="row"><div><div class="muted text-sm">{{ c.author }} · {{ c.createdAt | date: 'short' }}</div><div class="whitespace-pre-line">{{ c.body }}</div></div></div>
        }
        <div class="mt-2 flex items-start gap-2">
          <mat-form-field class="flex-1" subscriptSizing="dynamic"><mat-label>{{ 'tasks.comment' | translate }}</mat-label><textarea matInput #body rows="2"></textarea></mat-form-field>
          <button mat-stroked-button type="button" (click)="comment(body)">{{ 'common.add' | translate }}</button>
        </div>

        <details class="mt-4"><summary>{{ 'common.history' | translate }}</summary>
          @for (h of t.history; track h.id) { <div class="row text-sm"><span dir="ltr">{{ h.action }}</span><span>{{ h.by }}</span><span class="muted">{{ h.at | date: 'short' }}</span></div> }
        </details>
      </mat-dialog-content>
    }
    <app-state [loading]="task.loading() && !task.data()" [error]="task.error()" (retry)="task.load()" />
    <mat-dialog-actions align="end"><button mat-button mat-dialog-close>{{ 'common.close' | translate }}</button></mat-dialog-actions>`,
})
export class TaskDialog {
  private readonly data = inject<DialogData>(MAT_DIALOG_DATA);
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly editor = taskEditor();
  private readonly act = actor();
  readonly download = downloader();
  readonly url = () => `/api/v1/projects/${this.data.projectId}/tasks/${this.data.taskId}`;
  readonly task = new Fetched<TaskDetail>(this.url);

  constructor() {
    void this.task.load();
  }

  can = (p: string) => this.auth.can(p, this.data.projectId);
  /** Mirrors the server: sign-off needs tasks.approve, and nobody approves their own work. */
  next = (t: Task) => TASK_NEXT[t.status].filter((to) => {
    const signOff = to === 'APPROVED' || t.status === 'APPROVED' || t.status === 'COMPLETED' || (t.status === 'PENDING_REVIEW' && to === 'IN_PROGRESS');
    if (signOff && !this.can('tasks.approve')) return false;
    return !(to === 'APPROVED' && t.assignees.some((a) => a.id === this.auth.me()?.id));
  });
  names = (t: Task) => t.assignees.map((a) => a.name).join(', ');
  dependencies = (t: Task) => t.dependencyIds.map((id) => this.data.all.find((x) => x.id === id)?.title ?? '—').join(', ');

  async setState(body: { status?: TaskStatus; progress?: number }): Promise<void> {
    await this.act(() => firstValueFrom(this.http.post(`${this.url()}/state`, body)), () => this.task.load());
  }

  async edit(t: Task): Promise<void> {
    if (await this.editor(this.data.projectId, t, this.data.all)) await this.task.load();
  }

  async comment(box: HTMLTextAreaElement): Promise<void> {
    if (!box.value.trim()) return;
    if (await this.act(() => firstValueFrom(this.http.post(`${this.url()}/comments`, { body: box.value })), () => this.task.load())) box.value = '';
  }

  async upload(element: HTMLInputElement): Promise<void> {
    const file = element.files?.[0];
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    element.value = '';
    await this.act(() => firstValueFrom(this.http.post(`${this.url()}/attachments`, body)), () => this.task.load());
  }
}

@Component({
  selector: 'app-tasks',
  imports: [...UI, DataTable, MatButtonToggleModule, CdkDropListGroup, CdkDropList, CdkDrag],
  template: `
    <div class="filters">
      <mat-button-toggle-group hideSingleSelectionIndicator [value]="view()" (change)="view.set($event.value)" [attr.aria-label]="'projects.tasks' | translate">
        @for (v of views; track v) { <mat-button-toggle [value]="v">{{ 'tasks.' + v | translate }}</mat-button-toggle> }
      </mat-button-toggle-group>
      <mat-form-field class="grow"><mat-icon matPrefix aria-hidden="true">search</mat-icon><mat-label>{{ 'common.search' | translate }}</mat-label><input matInput #q (input)="search.set(q.value)" /></mat-form-field>
      <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'common.status' | translate }}</mat-label>
        <mat-select value="" (selectionChange)="status.set($event.value)">
          <mat-option value="">{{ 'common.all' | translate }}</mat-option>
          @for (s of statuses; track s) { <mat-option [value]="s">{{ 'taskStatus.' + s | translate }}</mat-option> }
        </mat-select></mat-form-field>
      <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'tasks.priority' | translate }}</mat-label>
        <mat-select value="" (selectionChange)="priority.set($event.value)">
          <mat-option value="">{{ 'common.all' | translate }}</mat-option>
          @for (p of priorities; track p) { <mat-option [value]="p">{{ 'priority.' + p | translate }}</mat-option> }
        </mat-select></mat-form-field>
      @if (can('tasks.create')) { <button mat-flat-button type="button" class="ms-auto" (click)="create()"><mat-icon>add</mat-icon>{{ 'tasks.new' | translate }}</button> }
    </div>
    <app-state [loading]="tasks.loading() && !tasks.data()" [error]="tasks.error()" (retry)="tasks.load()" />

    @if (tasks.data()) {
      @switch (view()) {
        @case ('list') { <mat-card appearance="outlined"><app-table [rows]="shown()" [columns]="columns" [actions]="actions" /></mat-card> }
        @case ('board') {
          <div class="board" cdkDropListGroup>
            @for (s of lanes; track s) {
              <section class="lane" cdkDropList [cdkDropListData]="s" (cdkDropListDropped)="drop($event)" [attr.aria-label]="'taskStatus.' + s | translate">
                <div class="lane-head">
                  <h3><span class="badge" [attr.data-status]="s">{{ 'taskStatus.' + s | translate }}</span></h3>
                  <span class="muted font-semibold">{{ inLane(s).length }}</span>
                </div>
                @for (t of inLane(s); track t.id) {
                  <div class="card" cdkDrag [cdkDragData]="t" [cdkDragDisabled]="!can('tasks.update')">
                    <button type="button" class="link" (click)="open(t)">{{ t.title }}</button>
                    <div class="meter mt-3"><span [style.width.%]="t.progress"></span></div>
                    <div class="muted mt-2 flex items-center justify-between gap-2 text-xs">
                      <span>{{ t.dueDate ?? '' }} · {{ t.progress }}%</span>
                      <span class="stack">@for (a of t.assignees; track a.id) { <app-avatar size="sm" [name]="a.name" [title]="a.name" /> }</span>
                    </div>
                    <span class="badge mt-2" [attr.data-status]="t.priority">{{ 'priority.' + t.priority | translate }}</span>
                  </div>
                }
              </section>
            }
          </div>
        }
        @case ('calendar') {
          <div class="mb-2 flex items-center gap-2">
            <button mat-stroked-button type="button" (click)="shift(-1)">{{ 'common.previous' | translate }}</button>
            <b dir="ltr">{{ month() }}</b>
            <button mat-stroked-button type="button" (click)="shift(1)">{{ 'common.next' | translate }}</button>
          </div>
          <div class="calendar">
            @for (name of weekdays(); track $index) { <div class="weekday">{{ name }}</div> }
            @for (d of days(); track d.date) {
              <div [class.out]="!d.inMonth" [class.today]="d.date === today">
                <span class="daynum">{{ d.day }}</span>
                @for (t of d.tasks; track t.id) { <button type="button" class="link event" (click)="open(t)">{{ t.title }}</button> }
              </div>
            }
          </div>
        }
        @case ('gantt') {
          <mat-card appearance="outlined" class="p-5">
            @if (gantt(); as g) {
              <div class="gantt-row muted text-sm"><span></span><div class="flex justify-between"><span>{{ g.from }}</span><span>{{ g.to }}</span></div></div>
              @for (r of g.rows; track r.task.id) {
                <div class="gantt-row">
                  <button type="button" class="link truncate text-start" (click)="open(r.task)">{{ r.task.title }}</button>
                  <div class="gantt-track">
                    <div class="gantt-bar" [style.inset-inline-start.%]="r.start" [style.width.%]="r.width" [title]="r.label"><span [style.width.%]="r.task.progress"></span></div>
                  </div>
                </div>
              }
            } @else { <app-empty icon="view_timeline" /> }
            <p class="muted mb-0 text-xs">{{ 'tasks.undated' | translate }}</p>
          </mat-card>
        }
      }
    }`,
})
export class TasksView implements OnInit {
  readonly projectId = input.required<string>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly dialog = inject(MatDialog);
  private readonly translate = inject(TranslateService);
  private readonly editor = taskEditor();
  private readonly act = actor();
  readonly tasks = new Fetched<Task[]>(() => `/api/v1/projects/${this.projectId()}/tasks`);
  readonly statuses = TASK_STATUSES;
  readonly priorities = PRIORITIES;
  readonly lanes: TaskStatus[] = TASK_STATUSES.filter((s) => s !== 'CANCELLED');
  readonly views = ['list', 'board', 'calendar', 'gantt'] as const;
  readonly view = signal<(typeof this.views)[number]>('list');
  readonly search = signal('');
  readonly status = signal('');
  readonly priority = signal('');
  readonly month = signal(new Date().toISOString().slice(0, 7));

  readonly today = iso(Date.now());
  private readonly language = inject(LanguageService);
  /** Monday first, in the reader's language. */
  readonly weekdays = computed(() => {
    const format = new Intl.DateTimeFormat(this.language.current(), { weekday: 'short', timeZone: 'UTC' });
    return Array.from({ length: 7 }, (_, i) => format.format(Date.UTC(2024, 0, 1 + i)));
  });

  readonly shown = computed(() => {
    const q = this.search().toLowerCase();
    return (this.tasks.data() ?? []).filter(
      (t) => (!this.status() || t.status === this.status()) && (!this.priority() || t.priority === this.priority()) &&
        (!q || t.title.toLowerCase().includes(q) || t.assignees.some((a) => a.name.toLowerCase().includes(q))),
    );
  });

  /** Six weeks starting on the Monday on or before the first of the month. */
  readonly days = computed(() => {
    const first = time(`${this.month()}-01`);
    const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY;
    return Array.from({ length: 42 }, (_, i) => {
      const date = iso(start + i * DAY);
      return { date, day: Number(date.slice(8)), inMonth: date.startsWith(this.month()), tasks: this.shown().filter((t) => t.dueDate === date) };
    });
  });

  readonly gantt = computed(() => {
    const dated = this.shown().filter((t) => t.startDate || t.dueDate)
      .map((t) => ({ task: t, from: time(t.startDate ?? t.dueDate!), to: time(t.dueDate ?? t.startDate!) + DAY }))
      .sort((a, b) => a.from - b.from);
    if (!dated.length) return null;
    const min = Math.min(...dated.map((d) => d.from));
    const max = Math.max(...dated.map((d) => d.to));
    const span = max - min;
    return {
      from: iso(min), to: iso(max - DAY),
      rows: dated.map((d) => ({
        task: d.task, start: ((d.from - min) / span) * 100, width: Math.max(((d.to - d.from) / span) * 100, 1),
        label: `${iso(d.from)} → ${iso(d.to - DAY)}`,
      })),
    };
  });

  readonly columns: Column<Task>[] = [
    { label: 'tasks.title', value: (t) => t.title },
    { label: 'common.status', value: (t) => this.translate.instant(`taskStatus.${t.status}`) as string, badge: (t) => t.status },
    { label: 'tasks.priority', value: (t) => this.translate.instant(`priority.${t.priority}`) as string, badge: (t) => t.priority },
    { label: 'tasks.assignees', value: (t) => t.assignees.map((a) => a.name).join(', ') || '—' },
    { label: 'tasks.due', value: (t) => t.dueDate },
    { label: 'tasks.progress', value: (t) => `${t.progress}%` },
  ];
  readonly actions: RowAction<Task>[] = [{ icon: 'open_in_new', label: 'common.edit', run: (t) => this.open(t) }];

  ngOnInit(): void {
    void this.tasks.load();
  }

  can(p: string): boolean {
    return this.auth.can(p, this.projectId());
  }

  inLane(s: TaskStatus): Task[] {
    return this.shown().filter((t) => t.status === s);
  }

  shift(by: number): void {
    const [y, m] = this.month().split('-').map(Number);
    this.month.set(new Date(Date.UTC(y!, m! - 1 + by, 1)).toISOString().slice(0, 7));
  }

  open(t: Task): void {
    this.dialog
      .open(TaskDialog, { data: { projectId: this.projectId(), taskId: t.id, all: this.tasks.data() ?? [] } satisfies DialogData, width: '760px', maxWidth: '96vw' })
      .afterClosed()
      .subscribe(() => void this.tasks.load());
  }

  async create(): Promise<void> {
    if (await this.editor(this.projectId(), null, this.tasks.data() ?? [])) await this.tasks.load();
  }

  /** The API decides whether the move is allowed; a refusal reloads the board. */
  async drop(event: CdkDragDrop<TaskStatus, TaskStatus, Task>): Promise<void> {
    const task = event.item.data;
    if (task.status === event.container.data) return;
    await this.act(
      () => firstValueFrom(this.http.post(`/api/v1/projects/${this.projectId()}/tasks/${task.id}/state`, { status: event.container.data })),
      () => this.tasks.load(),
    );
  }
}
