import { PagedList } from '../shared/paged-list';
import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import { Validators } from '@angular/forms';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { Leave, Timesheet } from '../core/operations';
import { Column, DataTable, Paged, RowAction, actor } from '../shared/data';
import { formOpener } from '../shared/form-dialog';
import { UI } from '../shared/material';

const req = [Validators.required];
@Component({
  imports: [...UI, DataTable, Paged],
  template: `
    <app-page-header [heading]="'nav.time' | translate" />
    <mat-tab-group>
      <mat-tab [label]="'leave.title' | translate">
        <div class="mt-4"><app-paged [list]="leave"><app-table [rows]="leave.items()" [columns]="leaveColumns" [actions]="leaveActions" /></app-paged></div>
      </mat-tab>
      <mat-tab [label]="'timesheet.title' | translate">
        <div class="mt-4"><app-paged [list]="sheets"><app-table [rows]="sheets.items()" [columns]="sheetColumns" [actions]="sheetActions" /></app-paged></div>
      </mat-tab>
    </mat-tab-group>`,
})
export class TimePage {
  private readonly http = inject(HttpClient);
  private readonly translate = inject(TranslateService);
  private readonly form = formOpener();
  private readonly act = actor();
  readonly leave = new PagedList<Leave>('/api/v1/leave-requests');
  readonly sheets = new PagedList<Timesheet>('/api/v1/timesheets');

  private label = (key: string) => this.translate.instant(key) as string;

  readonly leaveColumns: Column<Leave>[] = [
    { label: 'employees.employee', value: (l) => l.employee, avatar: true },
    { label: 'leave.type', value: (l) => this.label(`leaveType.${l.type}`) },
    { label: 'common.from', value: (l) => l.startDate },
    { label: 'common.to', value: (l) => l.endDate },
    { label: 'common.status', value: (l) => this.label(`reviewStatus.${l.status}`), badge: (l) => l.status },
    { label: 'common.note', value: (l) => l.decisionNote ?? l.reason },
  ];
  readonly leaveActions: RowAction<Leave>[] = [
    { icon: 'check', label: 'common.approve', show: (l) => l.canDecide, run: (l) => void this.decide(`leave-requests/${l.id}`, true, () => this.leave.reload()) },
    { icon: 'close', label: 'common.reject', show: (l) => l.canDecide, run: (l) => void this.decide(`leave-requests/${l.id}`, false, () => this.leave.reload()) },
    { icon: 'undo', label: 'common.cancel', show: (l) => l.mine && l.status === 'PENDING',
      run: (l) => void this.act(() => firstValueFrom(this.http.post(`/api/v1/leave-requests/${l.id}/cancel`, {})), () => this.leave.reload()) },
  ];
  readonly sheetColumns: Column<Timesheet>[] = [
    { label: 'employees.employee', value: (s) => s.employee, avatar: true },
    { label: 'timesheet.week', value: (s) => s.weekStart },
    { label: 'attendance.hours', value: (s) => s.hours },
    { label: 'common.project', value: (s) => [...new Set(s.entries.map((e) => e.project))].join(', ') },
    { label: 'common.status', value: (s) => this.label(`sheetStatus.${s.status}`), badge: (s) => s.status },
  ];
  readonly sheetActions: RowAction<Timesheet>[] = [
    { icon: 'check', label: 'common.approve', show: (s) => s.canDecide, run: (s) => void this.decide(`timesheets/${s.id}`, true, () => this.sheets.reload()) },
    { icon: 'close', label: 'common.reject', show: (s) => s.canDecide, run: (s) => void this.decide(`timesheets/${s.id}`, false, () => this.sheets.reload()) },
  ];

  private async decide(path: string, approve: boolean, reload: () => unknown): Promise<void> {
    const url = `/api/v1/${path}/decision`;
    if (approve) {
      await this.act(() => firstValueFrom(this.http.post(url, { approve })), reload);
      return;
    }
    const saved = await this.form({
      title: 'common.reject',
      fields: [{ name: 'reason', label: 'common.reason', type: 'textarea', validators: req, wide: true }],
      save: (v) => firstValueFrom(this.http.post(url, { approve, ...v })),
    });
    if (saved) reload();
  }
}
