import { PageQuery, paging } from '../../common/pagination';
import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AttendanceStatus, Employee, LeaveType, Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsNumber, IsString, IsUUID, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { Authenticated, ProjectPermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { addDays, fromDay, isMonday, toDay } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { companyToday, fullName, writableProject } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { DecisionDto } from '../planning/planning';
import { priceAttendance } from './costing';
import { worked } from './pay';

const ATTENDANCE: AttendanceStatus[] = ['PRESENT', 'ABSENT', 'SICK', 'LEAVE'];
const LEAVE_TYPES: LeaveType[] = ['ANNUAL', 'SICK', 'UNPAID', 'OTHER'];

const present = (_: unknown, v: unknown) => v !== null && v !== undefined && v !== '';
export class AttendanceEntryDto {
  @IsUUID() employeeId: string;
  @IsIn(ATTENDANCE) status: AttendanceStatus;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24) hours: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24) overtimeHours: number;
  @Optional() @IsString() @MaxLength(300) note?: string;
  /** Which phase the day was spent on; omitted keeps what was there. */
  @ValidateIf(present) @IsUUID() phaseId?: string | null;
}
export class AttendanceDto {
  @IsDateString() date: string;
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => AttendanceEntryDto) entries: AttendanceEntryDto[];
}
export class CheckInDto {
  @IsUUID() projectId: string;
}
export class LeaveDto {
  /** Omitted: the request is for yourself. */
  @ValidateIf(present) @IsUUID() employeeId?: string;
  @IsIn(LEAVE_TYPES) type: LeaveType;
  @IsDateString() startDate: string;
  @IsDateString() endDate: string;
  @Optional() @IsString() @MaxLength(1000) reason?: string;
}
export class EntryDto {
  @IsUUID() projectId: string;
  @ValidateIf(present) @IsUUID() phaseId?: string | null;
  @ValidateIf(present) @IsUUID() taskId?: string | null;
  @IsDateString() date: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24) hours: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24) overtimeHours: number;
}
export class TimesheetDto {
  @IsDateString() weekStart: string;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => EntryDto) entries: EntryDto[];
}

/** The project's team, and whoever was pointed on it for that day. */
const onProjectThatDay = (projectId: string, date: Date): Prisma.EmployeeWhereInput =>
  ({ OR: [{ assignments: { some: { projectId } } }, { rel_Attendance_employee: { some: { projectId, date } } }] });

const WITH_EMPLOYEE = { employee: { include: { assignments: true } }, entries: { include: { project: true, task: true } } } satisfies Prisma.TimesheetInclude;
type SheetRow = Prisma.TimesheetGetPayload<{ include: typeof WITH_EMPLOYEE }>;

const own = (actor: Actor, e: { userId: string | null }) => e.userId === actor.id;
const onAnyProject = (actor: Actor, e: { assignments: { projectId: string }[] }, permission: 'attendance.view' | 'attendance.approve') =>
  actor.access.can(permission) || e.assignments.some((a) => actor.access.can(permission, a.projectId));
/** Own records, plus those of people on projects where the caller may see attendance. Filtered in the database so paging stays correct. */
function visibleStaff(actor: Actor, search?: string): { AND: { OR?: { employee: Prisma.EmployeeWhereInput }[]; employee?: Prisma.EmployeeWhereInput }[] } {
  const scope = actor.access.projectScope('attendance.view');
  const contains = search ? { contains: search, mode: 'insensitive' as const } : undefined;
  return {
    AND: [
      scope.all ? {} : { OR: [{ employee: { userId: actor.id } }, { employee: { assignments: { some: { projectId: { in: scope.ids } } } } }] },
      contains ? { employee: { OR: [{ firstName: contains }, { lastName: contains }] } } : {},
    ],
  };
}
/** A week is approved as a whole, so the approver needs rights on every project in it. */
const canApproveSheet = (actor: Actor, s: SheetRow) =>
  !own(actor, s.employee) && s.entries.every((e) => actor.access.can('attendance.approve', e.projectId));

export class TimesheetQuery extends PageQuery {
  @Optional() @IsIn(['true', 'false']) mine?: string;
  @Optional() @IsDateString() weekStart?: string;
}

@Injectable()
export class TimeService {
  constructor(private readonly db: Database) {}

  sheet(actor: Actor, projectId: string, date: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const day = date || (await companyToday(tx, actor.companyId));
      const employees = await tx.employee.findMany({ where: onProjectThatDay(projectId, fromDay(day)), orderBy: { lastName: 'asc' } });
      const records = await tx.attendance.findMany({ where: { projectId, date: fromDay(day) } });
      const phases = await tx.projectPhase.findMany({ where: { projectId }, orderBy: { sortOrder: 'asc' } });
      return {
        date: day,
        phases: phases.map((p) => ({ id: p.id, name: p.name })),
        rows: employees.map((e) => {
          const r = records.find((x) => x.employeeId === e.id);
          return {
            employeeId: e.id, name: fullName(e), position: e.position, self: own(actor, e),
            record: r ? { status: r.status, hours: r.hours.toNumber(), overtimeHours: r.overtimeHours.toNumber(), note: r.note, checkIn: r.checkIn, checkOut: r.checkOut } : null,
          };
        }),
      };
    });
  }

  async record(actor: Actor, projectId: string, dto: AttendanceDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      const date = fromDay(dto.date);
      if (toDay(date)! > (await companyToday(tx, actor.companyId))) throw badRequest('FUTURE_DATE', 'The date is in the future');
      for (const entry of dto.entries) {
        const employee = await tx.employee.findFirst({ where: { id: entry.employeeId, ...onProjectThatDay(projectId, date) } });
        if (!employee) throw badRequest('NOT_ASSIGNED', 'The employee is not assigned to this project');
        if (own(actor, employee)) throw forbidden('SELF_CHANGE', 'Use check-in for your own attendance');
        if (entry.overtimeHours > entry.hours) throw badRequest('INVALID_HOURS', 'Overtime cannot exceed total hours');
        await this.assertDayTotal(tx, entry.employeeId, date, projectId, entry.hours);
        const where = { employeeId_date_projectId: { employeeId: entry.employeeId, date, projectId } };
        const existing = await tx.attendance.findUnique({ where });
        if (existing && !actor.access.can('attendance.update', projectId)) throw forbidden();
        if (entry.phaseId && !(await tx.projectPhase.count({ where: { id: entry.phaseId, projectId } }))) {
          throw badRequest('INVALID_REFERENCE', 'Choose a phase of the project');
        }
        const data = {
          status: entry.status, hours: entry.hours, overtimeHours: entry.overtimeHours, note: entry.note, recordedById: actor.id,
          phaseId: entry.phaseId || undefined,
        };
        const saved = await tx.attendance.upsert({ where, create: { ...data, companyId: actor.companyId, projectId, employeeId: entry.employeeId, date }, update: data });
        await priceAttendance(tx, { id: saved.id });
      }
      await audit(tx, actor, client, { action: 'attendance.record', entityType: 'project', entityId: projectId, after: { date: dto.date, entries: dto.entries } });
    });
  }

  myWork(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const employee = await tx.employee.findUnique({ where: { userId: actor.id }, include: { assignments: { include: { project: true } } } });
      if (!employee) return { employee: null };
      const today = await companyToday(tx, actor.companyId);
      const projectIds = employee.assignments.map((a) => a.projectId);
      const [open, tasks, phases, attendance] = await Promise.all([
        tx.attendance.findFirst({ where: { employeeId: employee.id, checkIn: { not: null }, checkOut: null }, include: { project: true } }),
        tx.task.findMany({ where: { projectId: { in: projectIds }, assignees: { some: { userId: actor.id } } }, orderBy: { title: 'asc' } }),
        tx.projectPhase.findMany({ where: { projectId: { in: projectIds } }, orderBy: { sortOrder: 'asc' } }),
        tx.attendance.findMany({ where: { employeeId: employee.id }, include: { project: true }, orderBy: { date: 'desc' }, take: 14 }),
      ]);
      return {
        employee: { id: employee.id, name: fullName(employee) },
        today,
        projects: employee.assignments.filter((a) => !a.project.archivedAt).map((a) => ({ id: a.projectId, name: a.project.name })),
        openCheckIn: open ? { projectId: open.projectId, project: open.project.name, since: open.checkIn } : null,
        tasks: tasks.map((t) => ({ id: t.id, projectId: t.projectId, title: t.title })),
        phases: phases.map((p) => ({ id: p.id, projectId: p.projectId, name: p.name })),
        attendance: attendance.map((a) => ({ date: toDay(a.date), project: a.project.name, status: a.status, hours: a.hours.toNumber(), overtimeHours: a.overtimeHours.toNumber() })),
      };
    });
  }

  async checkIn(actor: Actor, projectId: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const employee = await this.me(tx, actor);
      await writableProject(tx, projectId);
      if (!(await tx.projectAssignment.count({ where: { employeeId: employee.id, projectId } }))) throw forbidden('NOT_ASSIGNED', 'You are not assigned to this project');
      await tx.$queryRaw`SELECT id FROM employees WHERE id = ${employee.id}::uuid FOR UPDATE`;
      if (await tx.attendance.count({ where: { employeeId: employee.id, checkIn: { not: null }, checkOut: null } })) {
        throw conflict('ALREADY_CHECKED_IN', 'Check out before checking in again');
      }
      const date = fromDay(await companyToday(tx, actor.companyId));
      if (await tx.attendance.count({ where: { employeeId: employee.id, date, projectId } })) {
        throw conflict('ALREADY_RECORDED', 'Attendance for today is already recorded');
      }
      await tx.attendance.create({ data: { companyId: actor.companyId, employeeId: employee.id, projectId, date, checkIn: new Date(), recordedById: actor.id } });
      await audit(tx, actor, client, { action: 'attendance.check_in', entityType: 'project', entityId: projectId });
    });
  }

  async checkOut(actor: Actor, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const employee = await this.me(tx, actor);
      const open = await tx.attendance.findFirst({ where: { employeeId: employee.id, checkIn: { not: null }, checkOut: null } });
      if (!open?.checkIn) throw conflict('NOT_CHECKED_IN', 'You are not checked in');
      const now = new Date();
      await tx.attendance.update({ where: { id: open.id }, data: { checkOut: now, ...worked(open.checkIn, now) } });
      await priceAttendance(tx, { id: open.id });
      await audit(tx, actor, client, { action: 'attendance.check_out', entityType: 'project', entityId: open.projectId });
    });
  }

  leave(actor: Actor, q: PageQuery) {
    const where: Prisma.LeaveRequestWhereInput = visibleStaff(actor, q.search);
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.leaveRequest.findMany({
        where, include: { employee: { include: { assignments: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...paging(q),
      });
      const items = rows.map((r) => ({
          id: r.id, employee: fullName(r.employee), type: r.type, startDate: toDay(r.startDate), endDate: toDay(r.endDate), reason: r.reason,
          status: r.status, decisionNote: r.decisionNote, mine: own(actor, r.employee),
          canDecide: r.status === 'PENDING' && !own(actor, r.employee) && r.requestedById !== actor.id && onAnyProject(actor, r.employee, 'attendance.approve'),
      }));
      return { items, total: await tx.leaveRequest.count({ where }), page: q.page, pageSize: q.pageSize };
    });
  }

  requestLeave(actor: Actor, dto: LeaveDto, client: Client) {
    if (dto.endDate < dto.startDate) throw badRequest('INVALID_DATES', 'The end date is before the start date');
    return this.db.tenant(actor.companyId, async (tx) => {
      const employee = dto.employeeId ? await tx.employee.findUnique({ where: { id: dto.employeeId } }) : await this.me(tx, actor);
      if (!employee) throw notFound();
      if (!own(actor, employee) && !actor.access.can('attendance.create')) throw forbidden();
      await tx.$queryRaw`SELECT id FROM employees WHERE id = ${employee.id}::uuid FOR UPDATE`;
      const startDate = fromDay(dto.startDate);
      const endDate = fromDay(dto.endDate);
      const overlap = await tx.leaveRequest.count({
        where: { employeeId: employee.id, status: { in: ['PENDING', 'APPROVED'] }, startDate: { lte: endDate }, endDate: { gte: startDate } },
      });
      if (overlap) throw conflict('LEAVE_OVERLAP', 'These dates overlap an existing request');
      const row = await tx.leaveRequest.create({
        data: { companyId: actor.companyId, employeeId: employee.id, type: dto.type, startDate, endDate, reason: dto.reason, requestedById: actor.id },
      });
      await audit(tx, actor, client, { action: 'leave.request', entityType: 'leave', entityId: row.id, after: dto });
      return { id: row.id };
    });
  }

  async decideLeave(actor: Actor, id: string, dto: DecisionDto, client: Client): Promise<void> {
    if (!dto.approve && !dto.reason?.trim()) throw badRequest('REASON_REQUIRED', 'Give a reason for rejecting');
    await this.db.tenant(actor.companyId, async (tx) => {
      const row = await tx.leaveRequest.findUnique({ where: { id }, include: { employee: { include: { assignments: true } } } });
      if (!row) throw notFound();
      if (own(actor, row.employee) || row.requestedById === actor.id) throw forbidden('OWN_REQUEST', 'Someone else must decide your own request');
      if (!onAnyProject(actor, row.employee, 'attendance.approve')) throw forbidden();
      const changed = await tx.leaveRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: dto.approve ? 'APPROVED' : 'REJECTED', decidedById: actor.id, decidedAt: new Date(), decisionNote: dto.reason },
      });
      if (!changed.count) throw conflict('ALREADY_DECIDED', 'This request was already decided');
      await audit(tx, actor, client, { action: dto.approve ? 'leave.approve' : 'leave.reject', entityType: 'leave', entityId: id, after: { reason: dto.reason } });
    });
  }

  async cancelLeave(actor: Actor, id: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const row = await tx.leaveRequest.findUnique({ where: { id }, include: { employee: true } });
      if (!row || (!own(actor, row.employee) && row.requestedById !== actor.id)) throw notFound();
      const changed = await tx.leaveRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      if (!changed.count) throw conflict('ALREADY_DECIDED', 'This request was already decided');
      await audit(tx, actor, client, { action: 'leave.cancel', entityType: 'leave', entityId: id });
    });
  }

  timesheets(actor: Actor, q: TimesheetQuery) {
    const where: Prisma.TimesheetWhereInput = {
      AND: [visibleStaff(actor, q.search), q.mine === 'true' ? { employee: { userId: actor.id } } : {}, q.weekStart ? { weekStart: fromDay(q.weekStart.slice(0, 10)) } : {}],
    };
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.timesheet.findMany({ where, include: WITH_EMPLOYEE, orderBy: [{ weekStart: 'desc' }, { id: 'asc' }], ...paging(q) });
      return { items: rows.map((s) => this.present(actor, s)), total: await tx.timesheet.count({ where }), page: q.page, pageSize: q.pageSize };
    });
  }

  saveTimesheet(actor: Actor, dto: TimesheetDto, client: Client) {
    const weekStart = dto.weekStart.slice(0, 10);
    if (!isMonday(weekStart)) throw badRequest('NOT_MONDAY', 'A week starts on Monday');
    const last = addDays(weekStart, 6);
    const perDay = new Map<string, number>();
    for (const e of dto.entries) {
      const day = e.date.slice(0, 10);
      if (day < weekStart || day > last) throw badRequest('OUTSIDE_WEEK', 'Every line must fall inside the week');
      if (e.hours + e.overtimeHours <= 0) throw badRequest('INVALID_HOURS', 'Every line needs hours');
      perDay.set(day, (perDay.get(day) ?? 0) + e.hours + e.overtimeHours);
    }
    if ([...perDay.values()].some((h) => h > 24)) throw badRequest('INVALID_HOURS', 'A day cannot exceed 24 hours');

    return this.db.tenant(actor.companyId, async (tx) => {
      const employee = await this.me(tx, actor);
      const assigned = new Set((await tx.projectAssignment.findMany({ where: { employeeId: employee.id } })).map((a) => a.projectId));
      const taskPhase = new Map<string, string | null>();
      for (const e of dto.entries) {
        if (!assigned.has(e.projectId)) throw badRequest('NOT_ASSIGNED', 'You are not assigned to this project');
        if (e.phaseId && !(await tx.projectPhase.count({ where: { id: e.phaseId, projectId: e.projectId } }))) throw badRequest('INVALID_REFERENCE', 'Choose a phase of the project');
        if (e.taskId) {
          const task = await tx.task.findFirst({ where: { id: e.taskId, projectId: e.projectId, assignees: { some: { userId: actor.id } } } });
          if (!task) throw badRequest('INVALID_REFERENCE', 'Choose one of your tasks on the project');
          taskPhase.set(task.id, task.phaseId);
        }
      }
      const key = { employeeId_weekStart: { employeeId: employee.id, weekStart: fromDay(weekStart) } };
      const sheet = await tx.timesheet.upsert({ where: key, create: { companyId: actor.companyId, employeeId: employee.id, weekStart: fromDay(weekStart) }, update: {} });
      // Claiming the row first keeps an approval from landing between the check and the rewrite.
      const claimed = await tx.timesheet.updateMany({ where: { id: sheet.id, status: { in: ['DRAFT', 'REJECTED'] } }, data: { status: 'DRAFT' } });
      if (!claimed.count) throw conflict('LOCKED', 'Submitted and approved timesheets cannot be changed');
      await tx.timesheetEntry.deleteMany({ where: { timesheetId: sheet.id } });
      await tx.timesheetEntry.createMany({
        data: dto.entries.map((e) => ({
          companyId: actor.companyId, timesheetId: sheet.id, projectId: e.projectId, phaseId: (e.taskId && taskPhase.get(e.taskId)) || e.phaseId || null, taskId: e.taskId || null,
          date: fromDay(e.date), hours: e.hours, overtimeHours: e.overtimeHours,
        })),
      });
      await audit(tx, actor, client, { action: 'timesheets.save', entityType: 'timesheet', entityId: sheet.id });
      return { id: sheet.id };
    });
  }

  async submitTimesheet(actor: Actor, id: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const sheet = await this.findSheet(tx, id);
      if (!own(actor, sheet.employee)) throw notFound();
      if (!sheet.entries.length) throw badRequest('EMPTY_TIMESHEET', 'Add hours before submitting');
      const changed = await tx.timesheet.updateMany({
        where: { id, status: { in: ['DRAFT', 'REJECTED'] } },
        data: { status: 'SUBMITTED', submittedAt: new Date(), rejectionReason: null },
      });
      if (!changed.count) throw conflict('INVALID_TRANSITION', 'This timesheet was already submitted');
      await audit(tx, actor, client, { action: 'timesheets.submit', entityType: 'timesheet', entityId: id });
    });
  }

  async decideTimesheet(actor: Actor, id: string, dto: DecisionDto, client: Client): Promise<void> {
    if (!dto.approve && !dto.reason?.trim()) throw badRequest('REASON_REQUIRED', 'Give a reason for rejecting');
    await this.db.tenant(actor.companyId, async (tx) => {
      const sheet = await this.findSheet(tx, id);
      if (own(actor, sheet.employee)) throw forbidden('OWN_REQUEST', 'Someone else must decide your own request');
      if (!canApproveSheet(actor, sheet)) throw forbidden();
      const changed = await tx.timesheet.updateMany({
        where: { id, status: 'SUBMITTED' },
        data: { status: dto.approve ? 'APPROVED' : 'REJECTED', decidedById: actor.id, decidedAt: new Date(), rejectionReason: dto.approve ? null : dto.reason },
      });
      if (!changed.count) throw conflict('ALREADY_DECIDED', 'This timesheet is not waiting for approval');
      await audit(tx, actor, client, { action: dto.approve ? 'timesheets.approve' : 'timesheets.reject', entityType: 'timesheet', entityId: id, after: { reason: dto.reason } });
    });
  }

  private present(actor: Actor, s: SheetRow) {
    return {
      id: s.id, employee: fullName(s.employee), weekStart: toDay(s.weekStart), status: s.status, rejectionReason: s.rejectionReason,
      mine: own(actor, s.employee), canDecide: s.status === 'SUBMITTED' && canApproveSheet(actor, s),
      hours: s.entries.reduce((sum, e) => sum + e.hours.toNumber() + e.overtimeHours.toNumber(), 0),
      entries: s.entries.map((e) => ({
        projectId: e.projectId, project: e.project.name, phaseId: e.phaseId, taskId: e.taskId, task: e.task?.title ?? null,
        date: toDay(e.date), hours: e.hours.toNumber(), overtimeHours: e.overtimeHours.toNumber(),
      })),
    };
  }

  private async findSheet(tx: Tx, id: string): Promise<SheetRow> {
    const sheet = await tx.timesheet.findUnique({ where: { id }, include: WITH_EMPLOYEE });
    if (!sheet) throw notFound();
    return sheet;
  }

  private async me(tx: Tx, actor: Actor): Promise<Employee> {
    const employee = await tx.employee.findUnique({ where: { userId: actor.id } });
    if (!employee || employee.status === 'TERMINATED') throw forbidden('NO_EMPLOYEE', 'Your account is not linked to an employee record');
    return employee;
  }

  private async assertDayTotal(tx: Tx, employeeId: string, date: Date, projectId: string, hours: number): Promise<void> {
    const other = await tx.attendance.aggregate({ where: { employeeId, date, projectId: { not: projectId } }, _sum: { hours: true } });
    if ((other._sum.hours?.toNumber() ?? 0) + hours > 24) throw badRequest('INVALID_HOURS', 'A day cannot exceed 24 hours');
  }
}

@ApiTags('time')
@ApiBearerAuth()
@Controller()
export class TimeController {
  constructor(private readonly time: TimeService) {}

  @ProjectPermission('attendance.view') @Get('projects/:id/attendance')
  sheet(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Query('date') date?: string) {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('INVALID_DATES', 'Use YYYY-MM-DD');
    return this.time.sheet(a, p, date ?? '');
  }

  @ProjectPermission('attendance.create') @Put('projects/:id/attendance') @HttpCode(204)
  record(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: AttendanceDto, @ClientInfo() c: Client) {
    return this.time.record(a, p, dto, c);
  }

  // Self-service: any signed-in user with a linked employee record.
  @Authenticated() @Get('me/work')
  work(@CurrentActor() a: Actor) { return this.time.myWork(a); }

  @Authenticated() @Post('me/check-in') @HttpCode(204)
  checkIn(@CurrentActor() a: Actor, @Body() dto: CheckInDto, @ClientInfo() c: Client) { return this.time.checkIn(a, dto.projectId, c); }

  @Authenticated() @Post('me/check-out') @HttpCode(204)
  checkOut(@CurrentActor() a: Actor, @ClientInfo() c: Client) { return this.time.checkOut(a, c); }

  @Authenticated() @Put('me/timesheet')
  save(@CurrentActor() a: Actor, @Body() dto: TimesheetDto, @ClientInfo() c: Client) { return this.time.saveTimesheet(a, dto, c); }

  @Authenticated() @Get('timesheets')
  timesheets(@CurrentActor() a: Actor, @Query() q: TimesheetQuery) { return this.time.timesheets(a, q); }

  @Authenticated() @Post('timesheets/:timesheetId/submit') @HttpCode(204)
  submit(@CurrentActor() a: Actor, @Param('timesheetId', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.time.submitTimesheet(a, id, c); }

  @Authenticated() @Post('timesheets/:timesheetId/decision') @HttpCode(204)
  decide(@CurrentActor() a: Actor, @Param('timesheetId', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @ClientInfo() c: Client) {
    return this.time.decideTimesheet(a, id, dto, c);
  }

  @Authenticated() @Get('leave-requests')
  leave(@CurrentActor() a: Actor, @Query() q: PageQuery) { return this.time.leave(a, q); }

  @Authenticated() @Post('leave-requests')
  request(@CurrentActor() a: Actor, @Body() dto: LeaveDto, @ClientInfo() c: Client) { return this.time.requestLeave(a, dto, c); }

  @Authenticated() @Post('leave-requests/:leaveId/decision') @HttpCode(204)
  decideLeave(@CurrentActor() a: Actor, @Param('leaveId', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @ClientInfo() c: Client) {
    return this.time.decideLeave(a, id, dto, c);
  }

  @Authenticated() @Post('leave-requests/:leaveId/cancel') @HttpCode(204)
  cancel(@CurrentActor() a: Actor, @Param('leaveId', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.time.cancelLeave(a, id, c); }
}
