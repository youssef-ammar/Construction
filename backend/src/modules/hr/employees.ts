import { PageQuery, paging } from '../../common/pagination';
import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, StreamableFile, UploadedFile, UseInterceptors, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { EmploymentStatus, Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsDateString, IsEmail, IsIn, IsNumber, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { Authenticated, ProjectPermission, RequirePermission } from '../../access/decorators';
import { Attachments, fileUpload, presentFile } from '../../common/attachments';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { fromDay, optionalDay, toDay } from '../../common/dates';
import { badRequest, forbidden, notFound } from '../../common/errors';
import { companyToday, fullName, writableProject } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import type { Upload } from '../../common/storage';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { priceAttendance } from './costing';

const present = (_: unknown, v: unknown) => v !== null && v !== undefined && v !== '';
const MONEY = /^\d{1,15}(\.\d{1,3})?$/;
const STATUSES: EmploymentStatus[] = ['ACTIVE', 'ON_LEAVE', 'TERMINATED'];

export class EmployeeDto {
  @Transform(trim) @IsString() @Length(1, 40) reference: string;
  @Transform(trim) @IsString() @Length(1, 80) firstName: string;
  @Transform(trim) @IsString() @Length(1, 80) lastName: string;
  @Optional() @IsString() @MaxLength(40) phone?: string;
  @ValidateIf(present) @IsEmail() email?: string;
  @Optional() @IsString() @MaxLength(300) address?: string;
  @Optional() @IsString() @MaxLength(100) position?: string;
  @ValidateIf(present) @IsUUID() departmentId?: string | null;
  @ValidateIf(present) @IsDateString() employmentDate?: string | null;
  @Optional() @IsIn(STATUSES) status?: EmploymentStatus;
  @Optional() @IsString() @MaxLength(120) emergencyName?: string;
  @Optional() @IsString() @MaxLength(40) emergencyPhone?: string;
  @ValidateIf(present) @IsUUID() userId?: string | null;
}
export class CompensationDto {
  @Matches(MONEY) monthlySalary: string;
  @Matches(MONEY) hourlyRate: string;
  @Optional() @Matches(MONEY) dailyRate?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(5) overtimeMultiplier: number;
}
export class CertificationDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @Optional() @IsString() @MaxLength(150) issuer?: string;
  @ValidateIf(present) @IsDateString() expiresOn?: string | null;
}
export class TeamDto {
  @Transform(trim) @IsString() @Length(2, 100) name: string;
  @ValidateIf(present) @IsUUID() supervisorId?: string | null;
  @ValidateIf(present) @IsUUID() projectId?: string | null;
  @IsArray() @ArrayUnique() @ArrayMaxSize(500) @IsUUID(undefined, { each: true }) memberIds: string[];
}
export class AssignDto {
  @IsUUID() employeeId: string;
}

/** Company-wide viewers see everyone; project roles see the people assigned to their projects. */
export function employeeScope(actor: Actor): Prisma.EmployeeWhereInput {
  const scope = actor.access.projectScope('employees.view');
  if (scope.all) return {};
  if (!scope.ids.length) throw forbidden();
  return { assignments: { some: { projectId: { in: scope.ids } } } };
}

const summary = (e: { id: string; reference: string; firstName: string; lastName: string; position: string | null; phone: string | null; status: EmploymentStatus }) => ({
  id: e.id, reference: e.reference, firstName: e.firstName, lastName: e.lastName, name: fullName(e), position: e.position, phone: e.phone, status: e.status,
});

@Injectable()
export class EmployeesService {
  constructor(private readonly db: Database, private readonly files: Attachments) {}

  list(actor: Actor, q: PageQuery) {
    const contains = q.search ? { contains: q.search, mode: 'insensitive' as const } : undefined;
    const where: Prisma.EmployeeWhereInput = {
      AND: [employeeScope(actor), contains ? { OR: [{ firstName: contains }, { lastName: contains }, { reference: contains }, { position: contains }] } : {}],
    };
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.employee.findMany({ where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }], ...paging(q) });
      return { items: rows.map(summary), total: await tx.employee.count({ where }), page: q.page, pageSize: q.pageSize };
    });
  }

  get(actor: Actor, id: string) {
    const where = employeeScope(actor);
    return this.db.tenant(actor.companyId, async (tx) => {
      const e = await tx.employee.findFirst({
        where: { AND: [where, { id }] },
        include: { certifications: true, attachments: true, assignments: { include: { project: true } }, department: true },
      });
      if (!e) throw notFound();
      // Home address, documents and account link are HR data, not site data.
      const hr = actor.access.can('employees.update');
      return {
        ...summary(e), email: e.email, department: e.department?.name ?? null, departmentId: e.departmentId, employmentDate: toDay(e.employmentDate),
        emergencyName: e.emergencyName, emergencyPhone: e.emergencyPhone,
        projects: e.assignments.filter((a) => actor.access.can('projects.view', a.projectId)).map((a) => ({ id: a.projectId, name: a.project.name })),
        certifications: e.certifications.map((c) => ({ id: c.id, name: c.name, issuer: c.issuer, expiresOn: toDay(c.expiresOn) })),
        ...(hr && { address: e.address, userId: e.userId, attachments: e.attachments.map(presentFile) }),
      };
    });
  }

  userOptions(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) =>
      (await tx.user.findMany({ where: { status: 'ACTIVE' }, orderBy: { lastName: 'asc' } })).map((u) => ({ id: u.id, name: `${fullName(u)} (${u.email})` })),
    );
  }

  save(actor: Actor, id: string | null, dto: EmployeeDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = id ? await tx.employee.findUnique({ where: { id } }) : null;
      if (id && !before) throw notFound();
      // Re-linking your own record would let you approve your own leave and hours.
      const link = dto.userId === undefined ? undefined : dto.userId || null;
      if (link !== undefined && link !== (before?.userId ?? null) && (link === actor.id || before?.userId === actor.id)) {
        throw forbidden('SELF_CHANGE', 'Another administrator must change your own employee link');
      }
      const data = {
        ...dto, userId: link, employmentDate: optionalDay(dto.employmentDate),
        departmentId: dto.departmentId === undefined ? undefined : dto.departmentId || null,
      };
      const row = id ? await tx.employee.update({ where: { id }, data }) : await tx.employee.create({ data: { ...data, companyId: actor.companyId } });
      await audit(tx, actor, client, { action: id ? 'employees.update' : 'employees.create', entityType: 'employee', entityId: row.id, after: dto });
      return summary(row);
    });
  }

  compensation(actor: Actor, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.mustExist(tx, id);
      const c = await tx.employeeCompensation.findUnique({ where: { employeeId: id } });
      return c
        ? { monthlySalary: c.monthlySalary.toFixed(3), hourlyRate: c.hourlyRate.toFixed(3), dailyRate: c.dailyRate.toFixed(3), overtimeMultiplier: c.overtimeMultiplier.toNumber(), currency: c.currency }
        : null;
    });
  }

  async setCompensation(actor: Actor, id: string, dto: CompensationDto, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const employee = await this.mustExist(tx, id);
      if (employee.userId === actor.id) throw forbidden('SELF_CHANGE', 'You cannot change your own pay');
      const { currency } = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      await tx.employeeCompensation.upsert({
        where: { employeeId: id },
        create: { ...dto, currency, employeeId: id, companyId: actor.companyId },
        update: { ...dto, currency },
      });
      if (dto.dailyRate && Number(dto.dailyRate) > 0 && (await tx.employeeRate.count({ where: { employeeId: id, projectId: null } }))) {
        const effectiveFrom = fromDay(await companyToday(tx, actor.companyId));
        const { count } = await tx.employeeRate.updateMany({ where: { employeeId: id, projectId: null, effectiveFrom }, data: { dailyRate: dto.dailyRate } });
        if (!count) await tx.employeeRate.create({ data: { companyId: actor.companyId, employeeId: id, effectiveFrom, dailyRate: dto.dailyRate } });
      }
      // Days worked before a rate was known get their cost now; priced days keep theirs.
      await priceAttendance(tx, { employeeId: id, cost: null });
      // Amounts stay out of the audit log, which more people can read than salaries.
      await audit(tx, actor, client, { action: 'employees.set_compensation', entityType: 'employee', entityId: id });
    });
  }

  addCertification(actor: Actor, id: string, dto: CertificationDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await this.mustExist(tx, id);
      const row = await tx.certification.create({ data: { ...dto, expiresOn: optionalDay(dto.expiresOn), employeeId: id, companyId: actor.companyId } });
      await audit(tx, actor, client, { action: 'employees.add_certification', entityType: 'employee', entityId: id, after: dto });
      return { id: row.id };
    });
  }

  async removeCertification(actor: Actor, id: string, certificationId: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const { count } = await tx.certification.deleteMany({ where: { id: certificationId, employeeId: id } });
      if (!count) throw notFound();
      await audit(tx, actor, client, { action: 'employees.remove_certification', entityType: 'employee', entityId: id });
    });
  }

  attach(actor: Actor, id: string, file: Upload | undefined) {
    return this.files.add(actor, { employeeId: id }, file, (tx) => this.mustExist(tx, id));
  }

  download(actor: Actor, id: string, attachmentId: string) {
    return this.files.download(actor, { employeeId: id }, attachmentId, (tx) => this.mustExist(tx, id));
  }

  teams(actor: Actor) {
    const scope = actor.access.projectScope('employees.view');
    const where: Prisma.TeamWhereInput = scope.all ? {} : { projectId: { in: scope.ids } };
    if (!scope.all && !scope.ids.length) throw forbidden();
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.team.findMany({ where, include: { members: { include: { employee: true } }, supervisor: true, project: true }, orderBy: { name: 'asc' } });
      return rows.map((t) => ({
        id: t.id, name: t.name, supervisorId: t.supervisorId, supervisor: t.supervisor ? fullName(t.supervisor) : null,
        projectId: t.projectId, project: t.project?.name ?? null,
        memberIds: t.members.map((m) => m.employeeId), members: t.members.map((m) => fullName(m.employee)),
      }));
    });
  }

  saveTeam(actor: Actor, id: string | null, dto: TeamDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const { memberIds, ...fields } = dto;
      const data = { name: fields.name, supervisorId: fields.supervisorId || null, projectId: fields.projectId || null };
      const team = id ? await tx.team.update({ where: { id }, data }) : await tx.team.create({ data: { ...data, companyId: actor.companyId } });
      await tx.teamMember.deleteMany({ where: { teamId: team.id } });
      await tx.teamMember.createMany({ data: memberIds.map((employeeId) => ({ companyId: actor.companyId, teamId: team.id, employeeId })) });
      await audit(tx, actor, client, { action: id ? 'teams.update' : 'teams.create', entityType: 'team', entityId: team.id, after: dto });
      return { id: team.id };
    });
  }

  async removeTeam(actor: Actor, id: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await tx.team.delete({ where: { id } });
      await audit(tx, actor, client, { action: 'teams.delete', entityType: 'team', entityId: id });
    });
  }

  assigned(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) =>
      (await tx.employee.findMany({ where: { assignments: { some: { projectId } } }, orderBy: { lastName: 'asc' } })).map(summary),
    );
  }

  /** Names only, so a project manager can staff a project without access to HR records. */
  assignable(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) =>
      (await tx.employee.findMany({ where: { status: { not: 'TERMINATED' }, assignments: { none: { projectId } } }, orderBy: { lastName: 'asc' } }))
        .map((e) => ({ id: e.id, name: `${e.reference} · ${fullName(e)}` })),
    );
  }

  async assign(actor: Actor, projectId: string, employeeId: string, add: boolean, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      const employee = await this.mustExist(tx, employeeId);
      if (add) {
        if (employee.status === 'TERMINATED') throw badRequest('TERMINATED', 'This employee has left the company');
        await tx.projectAssignment.create({ data: { companyId: actor.companyId, projectId, employeeId } });
      } else if (!(await tx.projectAssignment.deleteMany({ where: { projectId, employeeId } })).count) {
        throw notFound();
      }
      await audit(tx, actor, client, { action: add ? 'projects.assign_employee' : 'projects.unassign_employee', entityType: 'project', entityId: projectId, after: { employeeId } });
    });
  }

  private async mustExist(tx: Tx, id: string) {
    const employee = await tx.employee.findUnique({ where: { id } });
    if (!employee) throw notFound();
    return employee;
  }
}

@ApiTags('employees')
@ApiBearerAuth()
@Controller()
export class EmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  /** Signed-in is enough to call; the query is limited to what the caller may see, else 403. */
  @Authenticated() @Get('employees')
  list(@CurrentActor() a: Actor, @Query() q: PageQuery) { return this.employees.list(a, q); }

  @RequirePermission('employees.create') @Post('employees')
  create(@CurrentActor() a: Actor, @Body() dto: EmployeeDto, @ClientInfo() c: Client) { return this.employees.save(a, null, dto, c); }

  @RequirePermission('employees.update') @Get('employee-user-options')
  users(@CurrentActor() a: Actor) { return this.employees.userOptions(a); }

  @Authenticated() @Get('employees/:employeeId')
  get(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string) { return this.employees.get(a, id); }

  @RequirePermission('employees.update') @Patch('employees/:employeeId')
  update(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Body() dto: EmployeeDto, @ClientInfo() c: Client) {
    return this.employees.save(a, id, dto, c);
  }

  @RequirePermission('employees.manage_salary') @Get('employees/:employeeId/compensation')
  async compensation(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string) {
    return { compensation: await this.employees.compensation(a, id) };
  }

  @RequirePermission('employees.manage_salary') @Put('employees/:employeeId/compensation') @HttpCode(204)
  setCompensation(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Body() dto: CompensationDto, @ClientInfo() c: Client) {
    return this.employees.setCompensation(a, id, dto, c);
  }

  @RequirePermission('employees.update') @Post('employees/:employeeId/certifications')
  certify(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Body() dto: CertificationDto, @ClientInfo() c: Client) {
    return this.employees.addCertification(a, id, dto, c);
  }

  @RequirePermission('employees.update') @Delete('employees/:employeeId/certifications/:certificationId') @HttpCode(204)
  uncertify(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Param('certificationId', ParseUUIDPipe) cert: string, @ClientInfo() c: Client) {
    return this.employees.removeCertification(a, id, cert, c);
  }

  @RequirePermission('employees.update') @Post('employees/:employeeId/attachments') @UseInterceptors(fileUpload())
  attach(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @UploadedFile() file?: Express.Multer.File) {
    return this.employees.attach(a, id, file);
  }

  @RequirePermission('employees.update') @Get('employees/:employeeId/attachments/:attachmentId')
  download(@CurrentActor() a: Actor, @Param('employeeId', ParseUUIDPipe) id: string, @Param('attachmentId', ParseUUIDPipe) f: string): Promise<StreamableFile> {
    return this.employees.download(a, id, f);
  }

  @Authenticated() @Get('teams')
  teams(@CurrentActor() a: Actor) { return this.employees.teams(a); }

  @RequirePermission('employees.update') @Post('teams')
  createTeam(@CurrentActor() a: Actor, @Body() dto: TeamDto, @ClientInfo() c: Client) { return this.employees.saveTeam(a, null, dto, c); }

  @RequirePermission('employees.update') @Patch('teams/:teamId')
  updateTeam(@CurrentActor() a: Actor, @Param('teamId', ParseUUIDPipe) id: string, @Body() dto: TeamDto, @ClientInfo() c: Client) {
    return this.employees.saveTeam(a, id, dto, c);
  }

  @RequirePermission('employees.update') @Delete('teams/:teamId') @HttpCode(204)
  removeTeam(@CurrentActor() a: Actor, @Param('teamId', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.employees.removeTeam(a, id, c); }

  @ProjectPermission('employees.view') @Get('projects/:id/employees')
  assigned(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.employees.assigned(a, p); }

  @ProjectPermission('projects.assign') @Get('projects/:id/employee-options')
  assignable(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.employees.assignable(a, p); }

  @ProjectPermission('projects.assign') @Post('projects/:id/employees') @HttpCode(204)
  assign(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: AssignDto, @ClientInfo() c: Client) {
    return this.employees.assign(a, p, dto.employeeId, true, c);
  }

  @ProjectPermission('projects.assign') @Delete('projects/:id/employees/:employeeId') @HttpCode(204)
  unassign(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('employeeId', ParseUUIDPipe) e: string, @ClientInfo() c: Client) {
    return this.employees.assign(a, p, e, false, c);
  }
}
