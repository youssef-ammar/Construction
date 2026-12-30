import { HttpClient } from '@angular/common/http';
import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../core/auth.service';
import { Supplier, SupplierDetail, SupplierKind, Suppliers } from '../core/operations';
import { Fetched, actor } from '../shared/data';
import { UI } from '../shared/material';
import { MoneyPipe } from '../shared/money.pipe';
import { supplierEditor } from '../shared/supplier-picker';
import { confirmer } from '../shared/ui';
import { periodOf } from './dashboard';
import { dates } from './payroll';

const PERIODS = ['ALL', 'MONTH', 'LAST_MONTH', 'YEAR'] as const;
type Period = (typeof PERIODS)[number];
const query = (p: Period) => {
  if (p === 'ALL') return '';
  const { from, to } = periodOf(p);
  return `?from=${from}&to=${to}`;
};
/** Status codes the stylesheet already colours. */
const TONE = { PAID: 'ACTIVE', PARTIAL: 'PENDING', UNPAID: 'DELAYED' } as const;

/** Everything done with one supplier: how much, on which projects, and what is left to pay. */
@Component({
  imports: [...UI, RouterLink, MoneyPipe],
  template: `
    <app-state [loading]="data.loading() && !data.data()" [error]="data.error()" (retry)="data.load()" />
    @if (data.data(); as s) {
      <app-page-header [heading]="s.name" [eyebrow]="s.service || ('suppliers.one_' + s.kind | translate)" [subtitle]="s.phone ?? undefined">
        <a mat-button routerLink="/categories"><mat-icon class="flip">arrow_back</mat-icon>{{ 'nav.categories' | translate }}</a>
        @if (may('update')) { <button mat-stroked-button type="button" (click)="edit(s)"><mat-icon>edit</mat-icon>{{ 'common.edit' | translate }}</button> }
        @if (may('delete') && !s.archived) { <button mat-stroked-button type="button" (click)="remove(s)"><mat-icon>person_remove</mat-icon>{{ 'common.remove' | translate }}</button> }
      </app-page-header>
      <div class="chips mb-4" role="group" [attr.aria-label]="'overview.period' | translate">
        @for (p of periods; track p) { <button type="button" [class.on]="period() === p" [attr.aria-pressed]="period() === p" (click)="choose(p)">{{ (p === 'ALL' ? 'suppliers.sinceStart' : 'overview.' + p) | translate }}</button> }
      </div>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div class="tile"><span class="icon-tile"><mat-icon>handshake</mat-icon></span><span class="muted">{{ 'suppliers.worked' | translate }}</span><b>{{ s.total | money: s.currency }}</b></div>
        <div class="tile" data-status="ACTIVE"><span class="icon-tile"><mat-icon>check_circle</mat-icon></span><span class="muted">{{ 'money.paid' | translate }}</span><b>{{ s.paid | money: s.currency }}</b></div>
        <div class="tile" [attr.data-status]="+s.outstanding ? 'PENDING' : null"><span class="icon-tile"><mat-icon>schedule</mat-icon></span><span class="muted">{{ 'money.toPay' | translate }}</span><b>{{ s.outstanding | money: s.currency }}</b></div>
      </div>
      @if (s.note) { <p class="muted mt-4 whitespace-pre-line">{{ s.note }}</p> }
      @if (s.projects.length) {
        <mat-card appearance="outlined" class="mt-4 p-5">
          <h2 class="section">{{ 'materialCosts.byProject' | translate }}</h2>
          @for (p of s.projects; track p.id) {
            <div class="bar-row"><div><span>@if (p.id) { <a [routerLink]="['/projects', p.id, 'money']">{{ p.name }}</a> } @else { {{ 'overview.noProject' | translate }} }</span><b>{{ p.total | money: s.currency }}</b></div>
              <div class="meter"><span [style.width.%]="(+p.total / +s.total) * 100"></span></div></div>
          }
        </mat-card>
      }
      <mat-card appearance="outlined" class="mt-4">
        <h2 class="section px-4 pt-4">{{ 'money.expenses' | translate }}</h2>
        <div class="table-scroll">
          <table class="data">
            <thead><tr>@for (h of ['common.date', 'common.project', 'money.amount', 'money.outstanding', 'money.status', 'common.note']; track h) { <th scope="col">{{ h | translate }}</th> }</tr></thead>
            <tbody>
              @for (e of s.expenses; track e.id) {
                <tr><td>{{ format.day(e.date) }}</td>
                  <td>@if (e.projectId) { <a [routerLink]="['/projects', e.projectId, 'money']">{{ e.project }}</a> } @else { {{ 'overview.noProject' | translate }} }</td>
                  <td class="font-semibold">{{ e.amount | money: s.currency }}</td><td>{{ e.outstanding | money: s.currency }}</td>
                  <td><span class="badge" [attr.data-status]="tone[e.status]">{{ 'money.status_' + e.status | translate }}</span></td>
                  <td>{{ note(e, s) || '—' }}</td></tr>
              }
            </tbody>
          </table>
        </div>
        @if (!s.expenses.length) { <app-empty icon="receipt_long" /> }
      </mat-card>
    }`,
})
export class SupplierPage implements OnInit {
  readonly supplierId = input.required<string>();
  private readonly auth = inject(AuthService);
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly editor = supplierEditor();
  private readonly confirm = confirmer();
  private readonly act = actor();
  readonly format = dates();
  readonly tone = TONE;
  readonly periods = PERIODS;
  readonly period = signal<Period>('ALL');
  readonly data = new Fetched<SupplierDetail>(() => `/api/v1/suppliers/${this.supplierId()}${query(this.period())}`);

  ngOnInit(): void {
    void this.data.load();
  }

  may(action: string): boolean {
    const any = this.auth.me()?.permissions.any ?? [];
    return any.includes(`suppliers.${action}`) || any.includes(`expenses.${action}`);
  }

  note = (e: SupplierDetail['expenses'][number], s: SupplierDetail) => [e.service !== s.service && e.service, e.number, e.note].filter(Boolean).join(' · ');

  choose(period: Period): void {
    this.period.set(period);
    void this.data.load();
  }

  async edit(s: Supplier): Promise<void> {
    if (await this.editor(s.kind, s)) await this.data.load();
  }

  async remove(s: Supplier): Promise<void> {
    if (!(await this.confirm('suppliers.removeAsk'))) return;
    if (await this.act(() => firstValueFrom(this.http.delete(`/api/v1/suppliers/${s.id}`)))) await this.router.navigateByUrl('/categories');
  }
}
