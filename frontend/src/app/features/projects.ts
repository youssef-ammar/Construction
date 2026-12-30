import { HttpClient } from '@angular/common/http';
import { Component, inject, input, signal, OnInit } from '@angular/core';
import { Validators } from '@angular/forms';
import { MatTabsModule } from '@angular/material/tabs';
import { ActivatedRoute, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { WorksView } from './works';
import { MoneyView } from './money';
import { PlanView } from './plan';
import { ReportsView } from './reports';
import { TasksView } from './tasks';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Member, MemberOptions, PROJECT_STATUSES, Project, ProjectStatus } from '../core/models';
import { NotifyService } from '../core/notify.service';
import { MoneyPipe } from '../shared/money.pipe';
import { Field, FormSpec, formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { PagedList } from '../shared/paged-list';
import { ProjectArt } from '../shared/skyline';
import { confirmer } from '../shared/ui';

/** Mirrors the API's transition model; the API remains the authority. */
const NEXT: Record<ProjectStatus, ProjectStatus[]> = {
  PLANNING: ['PENDING_APPROVAL', 'CANCELLED'],
  PENDING_APPROVAL: ['PLANNING', 'ACTIVE', 'CANCELLED'],
  ACTIVE: ['ON_HOLD', 'DELAYED', 'COMPLETED', 'CANCELLED'],
  ON_HOLD: ['ACTIVE', 'CANCELLED'],
  DELAYED: ['ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  COMPLETED: ['ACTIVE'],
  CANCELLED: ['PLANNING'],
};
const money = Validators.pattern(/^\d{1,16}(\.\d{1,2})?$/);

interface Choice { id: string; name: string }

function projectFields(project: Project | null, financials: boolean, clients: Choice[], people: Choice[]): Field[] {
  const select = (name: string, label: string, value: string, list: Choice[]): Field => ({
    name, label, type: 'select', value, options: [{ value: '', labelKey: 'common.none' }, ...list.map((c) => ({ value: c.id, label: c.name }))],
  });
  return [
    { name: 'reference', label: 'projects.reference', value: project?.reference, validators: [Validators.required, Validators.maxLength(40)] },
    { name: 'name', label: 'common.name', value: project?.name, validators: [Validators.required, Validators.minLength(2)] },
    ...(project
      ? [{
          name: 'status', label: 'common.status', type: 'select' as const, value: project.status,
          options: [project.status, ...NEXT[project.status]].map((s) => ({ value: s, labelKey: `projectStatus.${s}` })),
        }]
      : []),
    { name: 'location', label: 'projects.location', value: project?.location },
    { name: 'projectType', label: 'projects.type', value: project?.projectType },
    ...(clients.length ? [select('clientId', 'projects.client', project?.client?.id ?? '', clients)] : []),
    ...(people.length
      ? [select('managerId', 'projects.manager', project?.manager?.id ?? '', people), select('supervisorId', 'projects.supervisor', project?.supervisor?.id ?? '', people)]
      : []),
    { name: 'startDate', label: 'projects.start', type: 'date', value: project?.startDate },
    { name: 'expectedEndDate', label: 'projects.end', type: 'date', value: project?.expectedEndDate },
    ...(financials
      ? [
          { name: 'contractValue', label: 'projects.contractValue', value: project?.contractValue ?? '0', validators: [Validators.required, money] },
          { name: 'initialBudget', label: 'projects.budget', value: project?.initialBudget ?? '0', validators: [Validators.required, money] },
        ]
      : []),
    { name: 'description', label: 'projects.description', type: 'textarea', value: project?.description, wide: true },
  ];
}

/** Pickers the caller is allowed to load; a missing permission simply hides the field. */
function projectChoices() {
  const http = inject(HttpClient);
  const auth = inject(AuthService);
  return async () => ({
    clients: auth.can('projects.view') ? await firstValueFrom(http.get<Choice[]>('/api/v1/clients')) : [],
    people: auth.can('users.view')
      ? (await firstValueFrom(http.get<{ items: { id: string; firstName: string; lastName: string }[] }>('/api/v1/users?pageSize=100&status=ACTIVE')))
          .items.map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}` }))
      : [],
  });
}

@Component({
  imports: [...UI, RouterLink, MoneyPipe, ProjectArt],
  template: `
    <app-page-header [heading]="'nav.projects' | translate">
      @if (auth.can('projects.create')) {
        <button mat-flat-button type="button" (click)="create()"><mat-icon>add</mat-icon>{{ 'projects.new' | translate }}</button>
      }
    </app-page-header>
    <div class="filters">
      <mat-form-field class="grow"><mat-icon matPrefix aria-hidden="true">search</mat-icon><mat-label>{{ 'common.search' | translate }}</mat-label>
        <input matInput #q (input)="list.filter('search', q.value)" /></mat-form-field>
      <mat-form-field subscriptSizing="dynamic"><mat-label>{{ 'common.status' | translate }}</mat-label>
        <mat-select value="" (selectionChange)="list.filter('status', $event.value)">
          <mat-option value="">{{ 'common.all' | translate }}</mat-option>
          @for (s of statuses; track s) { <mat-option [value]="s">{{ 'projectStatus.' + s | translate }}</mat-option> }
        </mat-select></mat-form-field>
      <mat-checkbox (change)="list.filter('archived', $event.checked ? 'true' : '')">{{ 'projects.archived' | translate }}</mat-checkbox>
    </div>
    <div class="gallery">
      <div>
        <table mat-table [dataSource]="list.items()">
          <ng-container matColumnDef="reference"><th mat-header-cell *matHeaderCellDef>{{ 'projects.reference' | translate }}</th>
            <td mat-cell *matCellDef="let p"><span class="muted mono">{{ p.reference }}</span></td></ng-container>
          <ng-container matColumnDef="name"><th mat-header-cell *matHeaderCellDef>{{ 'common.name' | translate }}</th>
            <td mat-cell *matCellDef="let p"><app-project-art [seed]="p.reference + p.name" /><a class="title" [routerLink]="['/projects', p.id]">{{ p.name }}</a></td></ng-container>
          <ng-container matColumnDef="status"><th mat-header-cell *matHeaderCellDef>{{ 'common.status' | translate }}</th>
            <td mat-cell *matCellDef="let p"><span class="badge" [attr.data-status]="p.status">{{ 'projectStatus.' + p.status | translate }}</span></td></ng-container>
          <ng-container matColumnDef="end"><th mat-header-cell *matHeaderCellDef>{{ 'projects.end' | translate }}</th>
            <td mat-cell *matCellDef="let p"><small>{{ 'projects.end' | translate }}</small>{{ p.expectedEndDate ?? '—' }}</td></ng-container>
          <ng-container matColumnDef="budget"><th mat-header-cell *matHeaderCellDef>{{ 'projects.budget' | translate }}</th>
            <td mat-cell *matCellDef="let p"><small>{{ 'projects.budget' | translate }}</small>{{ p.initialBudget | money: p.currency }}</td></ng-container>
          <tr mat-header-row *matHeaderRowDef="columns"></tr>
          <tr mat-row *matRowDef="let row; columns: columns"></tr>
        </table>
      </div>
      <app-state [loading]="list.loading()" [error]="list.failed()" [empty]="!list.total()" (retry)="list.reload()" />
      <mat-paginator [length]="list.total()" [pageIndex]="list.page" [pageSize]="list.pageSize" [pageSizeOptions]="[10, 25, 50, 100]" (page)="list.paginate($event)" />
    </div>`,
})
export class ProjectsPage {
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly choices = projectChoices();
  readonly list = new PagedList<Project>('/api/v1/projects');
  readonly statuses = PROJECT_STATUSES;
  readonly columns = ['reference', 'name', 'status', 'end', 'budget'];

  async create(): Promise<void> {
    const { clients, people } = await this.choices();
    const spec: FormSpec = {
      title: 'projects.new',
      fields: projectFields(null, this.auth.can('projects.view_financials'), clients, people),
      save: (v) => firstValueFrom(this.http.post('/api/v1/projects', v)),
    };
    if (await this.form(spec)) this.list.reload();
  }
}

@Component({
  imports: [...UI, MoneyPipe, RouterLink, RouterLinkActive, MatTabsModule, MoneyView, WorksView, PlanView, TasksView, ReportsView, ProjectArt],
  template: `
    @if (project(); as p) {
      <header class="cover">
        <app-project-art [seed]="p.reference + p.name" [wide]="true" />
        <div class="cover-body">
          <div class="min-w-0">
            <div class="cover-ref" dir="ltr">{{ p.reference }}</div>
            <h1>{{ p.name }}</h1>
            <div class="cover-facts">
              <span class="badge" [attr.data-status]="p.status">{{ 'projectStatus.' + p.status | translate }}</span>
              @if (p.location) { <span><mat-icon aria-hidden="true">location_on</mat-icon>{{ p.location }}</span> }
              @if (p.manager) { <span><mat-icon aria-hidden="true">person</mat-icon>{{ p.manager.name }}</span> }
              @if (p.expectedEndDate) { <span><mat-icon aria-hidden="true">event</mat-icon>{{ p.expectedEndDate }}</span> }
            </div>
          </div>
          <div class="flex flex-wrap gap-2">
            @if (auth.can('projects.assign', p.id)) {
              <button mat-stroked-button type="button" [attr.aria-expanded]="access()" (click)="access.set(!access())"><mat-icon>group</mat-icon>{{ 'projects.access' | translate }}</button>
            }
            @if (auth.can('projects.update', p.id) && !p.archived) {
              <button mat-stroked-button type="button" (click)="edit(p)"><mat-icon>edit</mat-icon>{{ 'common.edit' | translate }}</button>
            }
            @if (auth.can('projects.delete', p.id)) {
              <button mat-stroked-button type="button" (click)="archive(p)"><mat-icon>{{ p.archived ? 'unarchive' : 'archive' }}</mat-icon>{{ (p.archived ? 'projects.restore' : 'projects.archive') | translate }}</button>
            }
          </div>
        </div>
      </header>
      @if (access()) {
          <mat-card appearance="outlined" class="mb-5 p-5">
            @if (auth.can('projects.assign', p.id)) {
              <div class="mb-2 flex justify-end"><button mat-flat-button type="button" (click)="addMember(p)"><mat-icon>person_add</mat-icon>{{ 'projects.addMember' | translate }}</button></div>
            }
            @for (m of members(); track m.id) {
              <div class="row">
                <div class="person flex-1"><app-avatar [name]="m.name" /><div class="min-w-0"><div class="row-title">{{ m.name }}</div><div class="muted truncate text-sm" dir="ltr">{{ m.email }}</div></div></div>
                <span class="badge">{{ m.roleName }}</span>
                @if (auth.can('projects.assign', p.id) && m.userId !== auth.me()?.id) {
                  <button mat-icon-button type="button" (click)="removeMember(p, m)" [attr.aria-label]="'common.remove' | translate"><mat-icon>person_remove</mat-icon></button>
                }
              </div>
            } @empty { <app-empty icon="group" /> }
          </mat-card>
      }
      <nav mat-tab-nav-bar [tabPanel]="panel" class="mb-5">
        @for (t of tabs(p.id); track t) {
          <a mat-tab-link [routerLink]="['/projects', p.id, t]" routerLinkActive #rla="routerLinkActive" [active]="rla.isActive">{{ 'projects.' + t | translate }}</a>
        }
      </nav>
      <mat-tab-nav-panel #panel>
        @switch (tab()) {
          @case ('works') { <app-works [projectId]="p.id" /> }
          @case ('money') { <app-money [projectId]="p.id" /> }
          @case ('plan') { <app-plan [projectId]="p.id" [currency]="p.currency" /> }
          @case ('tasks') { <app-tasks [projectId]="p.id" /> }
          @case ('reports') { <app-reports [projectId]="p.id" /> }
          @default {
          <mat-card appearance="outlined" class="p-6">
            <dl class="details">
              <div><dt>{{ 'projects.location' | translate }}</dt><dd>{{ p.location || '—' }}</dd></div>
              <div><dt>{{ 'projects.manager' | translate }}</dt><dd>{{ p.manager?.name ?? '—' }}</dd></div>
              <div><dt>{{ 'projects.supervisor' | translate }}</dt><dd>{{ p.supervisor?.name ?? '—' }}</dd></div>
              <div><dt>{{ 'projects.client' | translate }}</dt><dd>{{ p.client?.name ?? '—' }}</dd></div>
              <div><dt>{{ 'projects.type' | translate }}</dt><dd>{{ p.projectType || '—' }}</dd></div>
              <div><dt>{{ 'projects.start' | translate }}</dt><dd>{{ p.startDate ?? '—' }}</dd></div>
              <div><dt>{{ 'projects.end' | translate }}</dt><dd>{{ p.expectedEndDate ?? '—' }}</dd></div>
              @if (p.contractValue !== undefined) {
                <div><dt>{{ 'projects.contractValue' | translate }}</dt><dd>{{ p.contractValue | money: p.currency }}</dd></div>
                <div><dt>{{ 'projects.budget' | translate }}</dt><dd>{{ p.initialBudget | money: p.currency }}</dd></div>
              }
              <div class="col-span-full"><dt>{{ 'projects.description' | translate }}</dt><dd class="whitespace-pre-line">{{ p.description || '—' }}</dd></div>
            </dl>
          </mat-card>
          }
        }
      </mat-tab-nav-panel>
    } @else {
      <app-state [loading]="!error()" [error]="error()" (retry)="load()" />
    }`,
})
export class ProjectPage implements OnInit {
  readonly id = input.required<string>();
  readonly tab = input('overview');
  private readonly choices = projectChoices();
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly notify = inject(NotifyService);
  private readonly form = formOpener();
  private readonly confirm = confirmer();
  readonly access = signal(false);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly project = signal<Project | null>(null);
  readonly members = signal<Member[]>([]);
  readonly error = signal<unknown>(null);

  ngOnInit(): void {
    // A project opens on its works.
    if (!this.route.snapshot.paramMap.get('tab') && this.auth.can('projects.view_financials', this.id())) {
      void this.router.navigate(['/projects', this.id(), 'works'], { replaceUrl: true });
    }
    void this.load();
  }

  async load(): Promise<void> {
    this.error.set(null);
    try {
      this.project.set(await firstValueFrom(this.http.get<Project>(this.url())));
      this.members.set(await firstValueFrom(this.http.get<Member[]>(`${this.url()}/members`)));
    } catch (e) {
      this.error.set(e);
    }
  }

  async edit(p: Project): Promise<void> {
    const { clients, people } = await this.choices();
    const saved = await this.form({
      title: 'common.edit',
      fields: projectFields(p, this.auth.can('projects.view_financials', p.id), clients, people),
      // Empty dates mean "not set".
      save: (v) => firstValueFrom(this.http.patch(this.url(), { ...v, startDate: v['startDate'] || null, expectedEndDate: v['expectedEndDate'] || null })),
    });
    if (saved) await this.load();
  }

  async archive(p: Project): Promise<void> {
    if (!p.archived && !(await this.confirm('projects.archiveAsk'))) return;
    await this.run(() => firstValueFrom(this.http.post(`${this.url()}/${p.archived ? 'restore' : 'archive'}`, {})));
  }

  async addMember(p: Project): Promise<void> {
    try {
      const options = await firstValueFrom(this.http.get<MemberOptions>(`${this.url()}/member-options`));
      const saved = await this.form({
        title: 'projects.addMember',
        fields: [
          { name: 'userId', label: 'projects.user', type: 'select', validators: [Validators.required], wide: true,
            options: options.users.map((u) => ({ value: u.id, label: `${u.name} (${u.email})` })) },
          { name: 'roleId', label: 'projects.role', type: 'select', validators: [Validators.required], wide: true,
            options: options.roles.map((r) => ({ value: r.id, label: r.name })) },
        ],
        save: (v) => firstValueFrom(this.http.post(`${this.url()}/members`, v)),
      });
      if (saved) await this.load();
    } catch (e) {
      this.notify.error(e);
    }
  }

  async removeMember(_p: Project, m: Member): Promise<void> {
    await this.run(() => firstValueFrom(this.http.delete(`${this.url()}/members/${m.id}`)));
  }

  /** Only the sections this user may open. */
  tabs(id: string): string[] {
    const can = (permission: string) => this.auth.can(permission, id);
    return [
      ...(can('projects.view_financials') ? ['works'] : []), 'overview', ...(can('projects.view_financials') && can('expenses.view') ? ['money'] : []), 'plan', ...(can('tasks.view') ? ['tasks'] : []), ...(can('daily_reports.view') ? ['reports'] : []),
    ];
  }

  private url(): string {
    return `/api/v1/projects/${this.id()}`;
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
      this.notify.success();
      await this.load();
    } catch (e) {
      this.notify.error(e);
    }
  }
}
