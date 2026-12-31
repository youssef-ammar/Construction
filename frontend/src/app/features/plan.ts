import { HttpClient } from '@angular/common/http';
import { Component, OnInit, inject, input } from '@angular/core';
import { Validators } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Milestone, Phase, Plan, Site } from '../core/operations';
import { Fetched, actor } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';

const req = [Validators.required];

@Component({
  selector: 'app-plan',
  imports: [...UI, MoneyPipe],
  template: `
    <app-state [loading]="plan.loading()" [error]="plan.error()" (retry)="plan.load()" />
    @if (plan.data(); as p) {
      @if (p.progress !== null) {
        <mat-card appearance="outlined" class="mb-4 p-5">
          <div class="mb-2 flex items-baseline justify-between"><span class="font-semibold">{{ 'plan.progress' | translate }}</span><b class="text-2xl">{{ p.progress }}%</b></div>
          <div class="meter"><span [style.width.%]="p.progress"></span></div>
        </mat-card>
      }
      <mat-card appearance="outlined" class="mb-4 p-5">
        <div class="card-head"><h2 class="section">{{ 'plan.phases' | translate }}</h2>
          @if (can('projects.update')) { <button mat-stroked-button type="button" (click)="phase(null)">{{ 'plan.addPhase' | translate }}</button> }</div>
        @for (ph of p.phases; track ph.id) {
          <div class="row flex-wrap">
            <div class="min-w-48 flex-1">
              <div>{{ ph.name }}</div>
              <div class="muted text-sm">{{ 'plan.weight' | translate }} {{ ph.weight }} · {{ ph.startDate ?? '—' }} → {{ ph.endDate ?? '—' }}
                @if (ph.budget !== undefined) { · {{ ph.budget | money: currency() }} }</div>
              <div class="meter mt-1"><span [style.width.%]="ph.progress"></span></div>
            </div>
            <b>{{ ph.progress }}%</b>
            @for (m of ph.pending; track m.id) {
              <span class="badge" data-status="PENDING_APPROVAL">{{ 'plan.waiting' | translate }}: {{ m.progress }}% · {{ m.by }}</span>
              @if (can('projects.approve') && !m.mine) {
                <button mat-button type="button" (click)="decide(m.id, true)">{{ 'common.approve' | translate }}</button>
                <button mat-button type="button" (click)="reject(m.id)">{{ 'common.reject' | translate }}</button>
              }
            }
            @if (can('daily_reports.create') && !ph.pending.length) { <button mat-button type="button" (click)="propose(ph)">{{ 'plan.propose' | translate }}</button> }
            @if (can('projects.update')) {
              <button mat-icon-button type="button" (click)="phase(ph)" [attr.aria-label]="'common.edit' | translate"><mat-icon>edit</mat-icon></button>
              @if (auth.mayUndo()) { <button mat-icon-button type="button" (click)="removePhase(ph)" [attr.aria-label]="'common.delete' | translate"><mat-icon>delete</mat-icon></button> }
            }
          </div>
        } @empty { <app-empty icon="flag" /> }
      </mat-card>

      <div class="grid gap-4 lg:grid-cols-2">
        <mat-card appearance="outlined" class="p-5">
          <div class="card-head"><h2 class="section">{{ 'plan.milestones' | translate }}</h2>
            @if (can('projects.update')) { <button mat-stroked-button type="button" (click)="milestone(null, p)">{{ 'plan.addMilestone' | translate }}</button> }</div>
          @for (m of p.milestones; track m.id) {
            <div class="row">
              <span class="icon-tile" [attr.data-status]="m.completed ? 'COMPLETED' : null"><mat-icon aria-hidden="true">{{ m.completed ? 'check_circle' : 'flag' }}</mat-icon></span>
              <span class="flex-1">{{ m.name }}</span><span class="muted text-sm">{{ m.dueDate }}</span>
              @if (can('projects.update')) {
                <button mat-button type="button" (click)="toggle(m)">{{ (m.completed ? 'plan.reopen' : 'plan.reached') | translate }}</button>
                <button mat-icon-button type="button" (click)="milestone(m, p)" [attr.aria-label]="'common.edit' | translate"><mat-icon>edit</mat-icon></button>
              }
            </div>
          } @empty { <app-empty icon="flag" /> }
        </mat-card>
        <mat-card appearance="outlined" class="p-5">
          <div class="card-head"><h2 class="section">{{ 'plan.sites' | translate }}</h2>
            @if (can('projects.update')) { <button mat-stroked-button type="button" (click)="site(null)">{{ 'plan.addSite' | translate }}</button> }</div>
          @for (s of p.sites; track s.id) {
            <div class="row"><div class="flex-1"><div>{{ s.name }}</div><div class="muted text-sm">{{ s.address }}</div></div>
              @if (can('projects.update')) { <button mat-icon-button type="button" (click)="site(s)" [attr.aria-label]="'common.edit' | translate"><mat-icon>edit</mat-icon></button> }</div>
          } @empty { <app-empty icon="flag" /> }
        </mat-card>
      </div>

    }`,
})
export class PlanView implements OnInit {
  readonly projectId = input.required<string>();
  readonly currency = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly form = formOpener();
  private readonly act = actor();
  readonly plan = new Fetched<Plan>(() => `${this.url()}/plan`);

  ngOnInit(): void {
    void this.plan.load();
  }

  can(permission: string): boolean {
    return this.auth.can(permission, this.projectId());
  }

  async phase(ph: Phase | null): Promise<void> {
    const saved = await this.form({
      title: 'plan.addPhase',
      fields: [
        { name: 'name', label: 'common.name', value: ph?.name, validators: req, wide: true },
        { name: 'weight', label: 'plan.weight', type: 'number', value: String(ph?.weight ?? 1), validators: req },
        { name: 'sortOrder', label: 'plan.order', type: 'number', value: String(ph?.sortOrder ?? 0) },
        { name: 'startDate', label: 'plan.start', type: 'date', value: ph?.startDate },
        { name: 'endDate', label: 'plan.end', type: 'date', value: ph?.endDate },
        ...(this.can('projects.view_financials') ? [{ name: 'budget', label: 'plan.budget', value: ph?.budget ?? '0', validators: req }] : []),
      ],
      save: (v) => this.send(ph ? 'patch' : 'post', `phases${ph ? '/' + ph.id : ''}`, v),
    });
    if (saved) await this.plan.load();
  }

  async propose(ph: Phase): Promise<void> {
    const saved = await this.form({
      title: 'plan.propose',
      fields: [
        { name: 'progress', label: 'plan.done', type: 'number', value: String(ph.progress), validators: [...req, Validators.min(0), Validators.max(100)], wide: true },
        { name: 'note', label: 'common.note', type: 'textarea', wide: true },
      ],
      save: (v) => this.send('post', `phases/${ph.id}/measurements`, v),
    });
    if (saved) await this.plan.load();
  }

  async decide(id: string, approve: boolean, reason?: string): Promise<void> {
    await this.act(() => this.send('post', `measurements/${id}/decision`, { approve, reason }), () => this.plan.load());
  }

  async reject(id: string): Promise<void> {
    const saved = await this.form({
      title: 'common.reject',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: req, wide: true }],
      save: (v) => this.send('post', `measurements/${id}/decision`, { approve: false, ...v }),
    });
    if (saved) await this.plan.load();
  }

  async removePhase(ph: Phase): Promise<void> {
    await this.act(() => firstValueFrom(this.http.delete(`${this.url()}/phases/${ph.id}`)), () => this.plan.load());
  }

  async milestone(m: Milestone | null, p: Plan): Promise<void> {
    const saved = await this.form({
      title: 'plan.addMilestone',
      fields: [
        { name: 'name', label: 'common.name', value: m?.name, validators: req, wide: true },
        { name: 'dueDate', label: 'plan.due', type: 'date', value: m?.dueDate, validators: req },
        { name: 'phaseId', label: 'tasks.phase', type: 'select', value: m?.phaseId ?? '',
          options: [{ value: '', labelKey: 'common.none' }, ...p.phases.map((x) => ({ value: x.id, label: x.name }))] },
      ],
      save: (v) => this.send(m ? 'patch' : 'post', `milestones${m ? '/' + m.id : ''}`, v),
    });
    if (saved) await this.plan.load();
  }

  async toggle(m: Milestone): Promise<void> {
    await this.act(() => this.send('post', `milestones/${m.id}/state`, { completed: !m.completed }), () => this.plan.load());
  }

  async site(s: Site | null): Promise<void> {
    const saved = await this.form({
      title: 'plan.addSite',
      fields: [
        { name: 'name', label: 'common.name', value: s?.name, validators: req, wide: true },
        { name: 'address', label: 'company.address', value: s?.address, wide: true },
        { name: 'latitude', label: 'plan.latitude', type: 'number', value: s?.latitude?.toString() },
        { name: 'longitude', label: 'plan.longitude', type: 'number', value: s?.longitude?.toString() },
      ],
      // An empty number must travel as "not set", never as zero.
      save: (v) => this.send(s ? 'patch' : 'post', `sites${s ? '/' + s.id : ''}`, {
        ...v, latitude: v['latitude'] === '' ? null : v['latitude'], longitude: v['longitude'] === '' ? null : v['longitude'],
      }),
    });
    if (saved) await this.plan.load();
  }

  private send(method: 'post' | 'patch', path: string, body: object): Promise<unknown> {
    return firstValueFrom(this.http.request(method, `${this.url()}/${path}`, { body }));
  }

  private url(): string {
    return `/api/v1/projects/${this.projectId()}`;
  }
}
