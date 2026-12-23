import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { Task } from '../core/operations';
import { AttendanceView } from './site-team';
import { TasksView } from './tasks';

const tick = () => new Promise((resolve) => setTimeout(resolve));

function create<T>(type: new () => T): { view: T; server: HttpTestingController } {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideTranslateService(), provideHttpClient(), provideHttpClientTesting()] });
  const fixture = TestBed.createComponent(type);
  fixture.componentRef.setInput('projectId', 'p1');
  return { view: fixture.componentInstance, server: TestBed.inject(HttpTestingController) };
}

const task = (id: string, startDate: string | null, dueDate: string | null) =>
  ({ id, title: id, status: 'TODO', priority: 'MEDIUM', startDate, dueDate, progress: 0, assignees: [], dependencyIds: [] }) as unknown as Task;

describe('task timeline', () => {
  it('places bars by date, counting both ends, and leaves undated tasks out', () => {
    const { view } = create(TasksView);
    view.tasks.data.set([task('late', '2026-01-06', '2026-01-10'), task('early', '2026-01-01', '2026-01-05'), task('none', null, null)]);
    const gantt = view.gantt()!;
    expect([gantt.from, gantt.to]).toEqual(['2026-01-01', '2026-01-10']);
    expect(gantt.rows.map((r) => [r.task.id, r.start, r.width])).toEqual([['early', 0, 50], ['late', 50, 50]]);
  });

  it('builds a six-week calendar starting on a Monday', () => {
    const { view } = create(TasksView);
    view.tasks.data.set([task('a', null, '2026-02-01')]);
    view.month.set('2026-02');
    const days = view.days();
    expect(days.length).toBe(42);
    expect(days[0]!.date).toBe('2026-01-26');
    expect(days.find((d) => d.date === '2026-02-01')!.tasks.length).toBe(1);
    view.shift(-2);
    expect(view.month()).toBe('2025-12');
  });
});

describe('attendance sheet', () => {
  it('sends only the rows that were changed, with no hours for absences', async () => {
    const { view, server } = create(AttendanceView);
    const rows = ['e1', 'e2', 'e3'].map((employeeId) => ({ employeeId, name: employeeId, position: null, self: false, record: null }));
    const loaded = view.load('2026-03-02');
    server.expectOne('/api/v1/projects/p1/attendance?date=2026-03-02').flush({ date: '2026-03-02', phases: [], rows });
    await loaded;

    view.set(view.rows()[0]!, 'status', 'PRESENT');
    view.set(view.rows()[1]!, 'status', 'ABSENT');
    void view.save();

    const request = server.expectOne('/api/v1/projects/p1/attendance');
    expect(request.request.body).toEqual({
      date: '2026-03-02',
      entries: [
        { employeeId: 'e1', status: 'PRESENT', note: '', hours: 8, overtimeHours: 0 },
        { employeeId: 'e2', status: 'ABSENT', note: '', hours: 0, overtimeHours: 0 },
      ],
    });
    await tick();
  });
});
