import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDateString, IsIn, IsNotEmpty, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { Authenticated, RequirePermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database } from '../../common/database/database';
import { addDays, fromDay, toDay } from '../../common/dates';
import { badRequest, forbidden, notFound } from '../../common/errors';
import { companyToday, writableProject } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { AMOUNT, VoidDto } from '../money/money';
import { sum } from '../money/totals';
import { account, INCLUDE } from '../payroll/payroll';
import { priceAttendance } from './costing';
import { STANDARD_DAY_HOURS } from './pay';

export class OuvrierDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(80) firstName: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(80) lastName: string;
  @Optional() @IsString() @MaxLength(100) position?: string;
  @Optional() @IsString() @MaxLength(40) phone?: string;
  /** The price of one day of work. */
  @Matches(AMOUNT) dailyRate: string;
}
export class BonusDto {
  @IsDateString() date: string;
  @Matches(AMOUNT) amount: string;
  @Optional() @IsString() @MaxLength(500) note?: string;
}
export class PointDto {
  @IsUUID() employeeId: string;
  /** A day, half a day, or not there. */
  @IsIn([0, 0.5, 1]) days: number;
  @Optional() @Matches(/^\d{1,15}(\.\d{1,3})?$/) overtimeAmount?: string;
}
export class PointageDto {
  @IsDateString() date: string;
  @IsUUID() projectId: string;
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => PointDto) entries: PointDto[];
}

const zero = new Prisma.Decimal(0);
const money = (d: Prisma.Decimal) => d.toFixed(3);
const fullName = (e: { firstName: string; lastName: string }) => `${e.firstName} ${e.lastName}`;

/** Workers, the days they are pointed on a project, and each one's card for a month. */
@Injectable()
export class PointageService {
  constructor(private readonly db: Database) {}

  workers(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const today = await companyToday(tx, actor.companyId);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const rows = await tx.employee.findMany({ where: { status: { not: 'TERMINATED' } }, include: INCLUDE, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] });
      return {
        currency,
        items: rows.map((w) => {
          const a = account(w, today);
          return { id: w.id, name: a.name, position: w.position, phone: w.phone, dailyRate: a.dailyRate, owed: a.owed };
        }),
      };
    });
  }

  addWorker(actor: Actor, dto: OuvrierDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const { dailyRate, ...person } = dto;
      const row = await tx.employee.create({ data: { ...person, reference: `OUV-${randomUUID().slice(0, 8)}`, companyId: actor.companyId } });
      await tx.employeeCompensation.create({
        data: { companyId: actor.companyId, employeeId: row.id, currency, dailyRate, hourlyRate: new Prisma.Decimal(dailyRate).dividedBy(STANDARD_DAY_HOURS).toDecimalPlaces(3) },
      });
      await audit(tx, actor, client, { action: 'employees.create', entityType: 'employee', entityId: row.id, after: person });
      return { id: row.id, name: fullName(row) };
    });
  }

  card(actor: Actor, id: string, asked?: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const today = await companyToday(tx, actor.companyId);
      const month = asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : today.slice(0, 7);
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      const worker = await tx.employee.findUnique({ where: { id }, include: INCLUDE });
      if (!worker) throw notFound();
      const mine = (d: Date) => toDay(d)!.startsWith(month);
      const days = worker.rel_Attendance_employee.filter((d) => mine(d.date));
      const paid = worker.payments.filter((p) => !p.voidedAt && mine(p.date));
      const bonuses = worker.bonuses.filter((b) => mine(b.date));
      const worked = (rows: typeof days) => sum(rows.map((d) => d.hours.minus(d.overtimeHours))).dividedBy(STANDARD_DAY_HOURS).toDecimalPlaces(2).toNumber();
      const [year, number] = month.split('-').map(Number) as [number, number];
      const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
      const overtime = sum(days.map((d) => d.overtimeAmount));
      const earned = sum(days.map((d) => d.cost ?? zero));
      const bonus = sum(bonuses.map((b) => b.amount));
      const acompte = sum(paid.map((p) => p.amount));
      const a = account(worker, today);
      return {
        currency, today, month, id, name: a.name, position: worker.position, phone: worker.phone, dailyRate: a.dailyRate,
        days: Array.from({ length }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, '0')}`;
          return {
            day: i + 1,
            worked: worked(days.filter((d) => toDay(d.date) === date)),
            acompte: money(sum(paid.filter((p) => toDay(p.date) === date).map((p) => p.amount))),
          };
        }),
        totals: {
          worked: worked(days), wages: money(earned.minus(overtime)), overtime: money(overtime), bonus: money(bonus), acompte: money(acompte),
          rest: money(earned.plus(bonus).minus(acompte)),
        },
        /** Everything still open with this worker, earlier months included. */
        balance: a.owed,
        unpricedDays: days.filter((d) => d.cost === null).length,
        bonuses: bonuses.map((b) => ({ id: b.id, date: toDay(b.date)!, amount: money(b.amount), note: b.note })),
      };
    });
  }

  addBonus(actor: Actor, id: string, dto: BonusDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const worker = await tx.employee.findUnique({ where: { id } });
      if (!worker) throw notFound();
      if (worker.userId === actor.id) throw forbidden('SELF_CHANGE', 'You cannot change your own pay');
      if (dto.date.slice(0, 10) > addDays(await companyToday(tx, actor.companyId), 1)) throw badRequest('FUTURE_DATE', 'The date is in the future');
      const row = await tx.employeeBonus.create({
        data: { companyId: actor.companyId, employeeId: id, createdById: actor.id, date: fromDay(dto.date), amount: dto.amount, note: dto.note || null },
      });
      await audit(tx, actor, client, { action: 'payroll.bonus', entityType: 'employee', entityId: id, after: { bonusId: row.id } });
      return { id: row.id };
    });
  }

  async cancelBonus(actor: Actor, id: string, bonusId: string, dto: VoidDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const { count } = await tx.employeeBonus.updateMany({ where: { id: bonusId, employeeId: id, voidedAt: null }, data: { voidedAt: new Date() } });
      if (!count) throw notFound();
      await audit(tx, actor, client, { action: 'payroll.cancel_bonus', entityType: 'employee', entityId: id, after: { bonusId, reason: dto.reason } });
    });
  }

  /** Every worker, wherever they were before, with what is already pointed for that day. */
  sheet(actor: Actor, date?: string, projectId?: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : await companyToday(tx, actor.companyId);
      const projects = (await tx.project.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } }))
        .filter((p) => actor.access.can('attendance.create', p.id));
      if (!projects.length) throw forbidden();
      const project = projects.find((p) => p.id === projectId)?.id ?? projects[0]!.id;
      const [workers, records] = await Promise.all([
        tx.employee.findMany({ where: { status: { not: 'TERMINATED' } }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] }),
        tx.attendance.findMany({ where: { date: fromDay(day) } }),
      ]);
      return {
        date: day, projectId: project, projects,
        rows: workers.filter((w) => w.userId !== actor.id).map((w) => {
          const own = records.filter((r) => r.employeeId === w.id);
          const here = own.find((r) => r.projectId === project);
          const days = (hours: Prisma.Decimal) => hours.dividedBy(STANDARD_DAY_HOURS).toDecimalPlaces(2).toNumber();
          return {
            employeeId: w.id, name: fullName(w), position: w.position,
            days: here ? days(here.hours.minus(here.overtimeHours)) : 0,
            overtimeAmount: here?.overtimeAmount.gt(0) ? money(here.overtimeAmount) : '',
            elsewhere: days(sum(own.filter((r) => r.projectId !== project).map((r) => r.hours.minus(r.overtimeHours)))),
          };
        }),
      };
    });
  }

  async point(actor: Actor, dto: PointageDto, client: Client): Promise<void> {
    const { projectId } = dto;
    if (!actor.access.can('attendance.create', projectId)) throw forbidden();
    await this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      const date = fromDay(dto.date);
      if (toDay(date)! > (await companyToday(tx, actor.companyId))) throw badRequest('FUTURE_DATE', 'The date is in the future');
      for (const entry of dto.entries) {
        const worker = await tx.employee.findFirst({ where: { id: entry.employeeId } });
        if (!worker) throw badRequest('INVALID_REFERENCE', 'Choose a worker from the list');
        if (worker.userId === actor.id) throw forbidden('SELF_CHANGE', 'Use check-in for your own attendance');
        const records = await tx.attendance.findMany({ where: { employeeId: worker.id, date } });
        const here = records.find((r) => r.projectId === projectId);
        if (here && !actor.access.can('attendance.update', projectId)) throw forbidden();
        if (!entry.days) {
          if (here) await tx.attendance.delete({ where: { id: here.id } });
          continue;
        }
        const elsewhere = sum(records.filter((r) => r.projectId !== projectId).map((r) => r.hours.minus(r.overtimeHours)));
        if (elsewhere.plus(entry.days * STANDARD_DAY_HOURS).gt(STANDARD_DAY_HOURS)) throw badRequest('DAY_FULL', `${fullName(worker)} is already pointed for more than that day`);
        // Pointing someone on a project is what puts them on it.
        await tx.projectAssignment.createMany({ data: [{ companyId: actor.companyId, projectId, employeeId: worker.id }], skipDuplicates: true });
        const data = { status: 'PRESENT' as const, hours: entry.days * STANDARD_DAY_HOURS, overtimeHours: 0, overtimeAmount: entry.overtimeAmount || '0', recordedById: actor.id };
        const saved = await tx.attendance.upsert({
          where: { employeeId_date_projectId: { employeeId: worker.id, date, projectId } },
          create: { ...data, companyId: actor.companyId, projectId, employeeId: worker.id, date }, update: data,
        });
        await priceAttendance(tx, { id: saved.id });
      }
      await audit(tx, actor, client, { action: 'attendance.record', entityType: 'project', entityId: projectId, after: { date: dto.date, entries: dto.entries } });
    });
  }
}

@ApiTags('pointage')
@ApiBearerAuth()
@Controller()
export class PointageController {
  constructor(private readonly pointage: PointageService) {}

  @RequirePermission('employees.manage_salary') @Get('ouvriers')
  workers(@CurrentActor() a: Actor) { return this.pointage.workers(a); }

  @RequirePermission('employees.manage_salary') @Post('ouvriers')
  add(@CurrentActor() a: Actor, @Body() dto: OuvrierDto, @ClientInfo() c: Client) { return this.pointage.addWorker(a, dto, c); }

  @RequirePermission('employees.manage_salary') @Get('ouvriers/:employeeId/fiche')
  card(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Query('month') month?: string) { return this.pointage.card(a, id, month); }

  @RequirePermission('employees.manage_salary') @Post('ouvriers/:employeeId/bonuses')
  bonus(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Body() dto: BonusDto, @ClientInfo() c: Client) { return this.pointage.addBonus(a, id, dto, c); }

  @RequirePermission('employees.manage_salary') @Post('ouvriers/:employeeId/bonuses/:bonusId/cancel') @HttpCode(204)
  cancel(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Param('bonusId', ParseUUIDPipe) b: string, @Body() dto: VoidDto, @ClientInfo() c: Client) {
    return this.pointage.cancelBonus(a, id, b, dto, c);
  }

  /** Signed-in is enough to call; only projects where the caller may record attendance are offered. */
  @Authenticated() @Get('pointage')
  sheet(@CurrentActor() a: Actor, @Query('date') date?: string, @Query('projectId') projectId?: string) { return this.pointage.sheet(a, date, projectId); }

  @Authenticated() @Put('pointage') @HttpCode(204)
  point(@CurrentActor() a: Actor, @Body() dto: PointageDto, @ClientInfo() c: Client) { return this.pointage.point(a, dto, c); }
}
