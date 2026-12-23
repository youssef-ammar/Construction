import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEmail, IsInt, IsNumber, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { ProjectPermission, RequirePermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { fromDay, optionalDay, toDay } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { fullName, writableProject } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { weightedProgress } from './progress';

const present = (_: unknown, v: unknown) => v !== null && v !== undefined && v !== '';
const MONEY = /^\d{1,15}(\.\d{1,3})?$/;

export class ClientDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @Optional() @IsString() @MaxLength(120) contactName?: string;
  @ValidateIf(present) @IsEmail() email?: string;
  @Optional() @IsString() @MaxLength(40) phone?: string;
  @Optional() @IsString() @MaxLength(300) address?: string;
  @Optional() @IsString() @MaxLength(60) taxId?: string;
}
export class SiteDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @Optional() @IsString() @MaxLength(300) address?: string;
  @ValidateIf(present) @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude?: number | null;
  @ValidateIf(present) @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude?: number | null;
}
export class PhaseDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(1000) weight: number;
  @Optional() @Type(() => Number) @IsInt() @Min(0) sortOrder?: number;
  @ValidateIf(present) @IsDateString() startDate?: string | null;
  @ValidateIf(present) @IsDateString() endDate?: string | null;
  @Optional() @Matches(MONEY) budget?: string;
}
export class MeasurementDto {
  @Type(() => Number) @IsInt() @Min(0) @Max(100) progress: number;
  @Optional() @IsString() @MaxLength(1000) note?: string;
}
export class DecisionDto {
  @IsBoolean() approve: boolean;
  @Optional() @IsString() @MaxLength(1000) reason?: string;
}
export class MilestoneDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @IsDateString() dueDate: string;
  @ValidateIf(present) @IsUUID() phaseId?: string | null;
}
export class MilestoneStateDto {
  @IsBoolean() completed: boolean;
}

@Injectable()
export class PlanningService {
  constructor(private readonly db: Database) {}

  clients(actor: Actor) {
    return this.db.tenant(actor.companyId, (tx) => tx.client.findMany({ orderBy: { name: 'asc' }, omit: { companyId: true } }));
  }

  saveClient(actor: Actor, id: string | null, dto: ClientDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const row = id
        ? await tx.client.update({ where: { id }, data: dto })
        : await tx.client.create({ data: { ...dto, companyId: actor.companyId } });
      await audit(tx, actor, client, { action: id ? 'clients.update' : 'clients.create', entityType: 'client', entityId: row.id, after: dto });
      return { id: row.id, name: row.name };
    });
  }

  overview(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const money = actor.access.can('projects.view_financials', projectId);
      const [phases, milestones, sites] = await Promise.all([
        tx.projectPhase.findMany({
          where: { projectId },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          include: { measurements: { where: { status: 'PENDING' }, include: { submittedBy: true } } },
        }),
        tx.milestone.findMany({ where: { projectId }, orderBy: { dueDate: 'asc' } }),
        tx.site.findMany({ where: { projectId }, orderBy: { name: 'asc' } }),
      ]);
      return {
        progress: weightedProgress(phases),
        phases: phases.map((p) => ({
          id: p.id, name: p.name, weight: p.weight.toNumber(), sortOrder: p.sortOrder, startDate: toDay(p.startDate), endDate: toDay(p.endDate),
          progress: p.progress,
          ...(money && { budget: p.budget.toFixed(3) }),
          pending: p.measurements.map((m) => ({
            id: m.id, progress: m.progress, note: m.note, by: fullName(m.submittedBy), mine: m.submittedById === actor.id,
          })),
        })),
        milestones: milestones.map((m) => ({ id: m.id, name: m.name, phaseId: m.phaseId, dueDate: toDay(m.dueDate), completed: !!m.completedAt })),
        sites: sites.map((s) => ({ id: s.id, name: s.name, address: s.address, latitude: s.latitude?.toNumber() ?? null, longitude: s.longitude?.toNumber() ?? null })),
      };
    });
  }

  saveSite(actor: Actor, projectId: string, id: string | null, dto: SiteDto, client: Client) {
    return this.write(actor, projectId, client, id ? 'sites.update' : 'sites.create', 'site', async (tx) => {
      if (id) await this.mustExist(tx.site.count({ where: { id, projectId } }));
      const data = { ...dto, latitude: dto.latitude === null || (dto.latitude as unknown) === '' ? null : dto.latitude, longitude: dto.longitude === null || (dto.longitude as unknown) === '' ? null : dto.longitude };
      return id ? tx.site.update({ where: { id }, data }) : tx.site.create({ data: { ...data, projectId, companyId: actor.companyId } });
    }, dto);
  }

  savePhase(actor: Actor, projectId: string, id: string | null, dto: PhaseDto, client: Client) {
    if (dto.budget !== undefined && !actor.access.can('projects.view_financials', projectId)) throw forbidden();
    if (dto.startDate && dto.endDate && dto.endDate < dto.startDate) throw badRequest('INVALID_DATES', 'The end date is before the start date');
    return this.write(actor, projectId, client, id ? 'phases.update' : 'phases.create', 'phase', async (tx) => {
      if (id) await this.mustExist(tx.projectPhase.count({ where: { id, projectId } }));
      const data = { ...dto, startDate: optionalDay(dto.startDate), endDate: optionalDay(dto.endDate) };
      return id ? tx.projectPhase.update({ where: { id }, data }) : tx.projectPhase.create({ data: { ...data, projectId, companyId: actor.companyId } });
    }, { ...dto, budget: undefined });
  }

  removePhase(actor: Actor, projectId: string, id: string, client: Client) {
    return this.write(actor, projectId, client, 'phases.delete', 'phase', async (tx) => {
      const phase = await tx.projectPhase.findFirst({ where: { id, projectId } });
      if (!phase) throw notFound();
      const used =
        (await tx.task.count({ where: { phaseId: id } })) + (await tx.milestone.count({ where: { phaseId: id } })) +
        (await tx.timesheetEntry.count({ where: { phaseId: id } })) + (await tx.phaseMeasurement.count({ where: { phaseId: id, status: 'APPROVED' } }));
      if (used) throw conflict('PHASE_IN_USE', 'This phase has tasks, milestones, time or approved progress');
      return tx.projectPhase.delete({ where: { id } });
    });
  }

  /** A measurement changes nothing until somebody else approves it. */
  propose(actor: Actor, projectId: string, phaseId: string, dto: MeasurementDto, client: Client) {
    return this.write(actor, projectId, client, 'phases.submit_progress', 'phase', async (tx) => {
      await this.mustExist(tx.projectPhase.count({ where: { id: phaseId, projectId } }));
      if (await tx.phaseMeasurement.count({ where: { phaseId, status: 'PENDING' } })) {
        throw conflict('ALREADY_PENDING', 'A progress measurement is already waiting for approval');
      }
      await tx.phaseMeasurement.create({ data: { ...dto, phaseId, companyId: actor.companyId, submittedById: actor.id } });
      return { id: phaseId };
    }, dto);
  }

  decide(actor: Actor, projectId: string, measurementId: string, dto: DecisionDto, client: Client) {
    if (!dto.approve && !dto.reason?.trim()) throw badRequest('REASON_REQUIRED', 'Give a reason for rejecting');
    return this.write(actor, projectId, client, dto.approve ? 'phases.approve_progress' : 'phases.reject_progress', 'phase', async (tx) => {
      const row = await tx.phaseMeasurement.findFirst({ where: { id: measurementId, phase: { projectId } } });
      if (!row) throw notFound();
      if (row.submittedById === actor.id) throw forbidden('OWN_REQUEST', 'Someone else must decide your own request');
      const changed = await tx.phaseMeasurement.updateMany({
        where: { id: measurementId, status: 'PENDING' },
        data: { status: dto.approve ? 'APPROVED' : 'REJECTED', decidedById: actor.id, decidedAt: new Date(), reason: dto.reason },
      });
      if (!changed.count) throw conflict('ALREADY_DECIDED', 'This request was already decided');
      if (dto.approve) await tx.projectPhase.update({ where: { id: row.phaseId }, data: { progress: row.progress } });
      return { id: row.phaseId };
    }, dto);
  }

  saveMilestone(actor: Actor, projectId: string, id: string | null, dto: MilestoneDto, client: Client) {
    return this.write(actor, projectId, client, id ? 'milestones.update' : 'milestones.create', 'milestone', async (tx) => {
      if (id) await this.mustExist(tx.milestone.count({ where: { id, projectId } }));
      if (dto.phaseId) await this.mustExist(tx.projectPhase.count({ where: { id: dto.phaseId, projectId } }));
      const data = { name: dto.name, dueDate: fromDay(dto.dueDate), phaseId: dto.phaseId || null };
      return id ? tx.milestone.update({ where: { id }, data }) : tx.milestone.create({ data: { ...data, projectId, companyId: actor.companyId } });
    }, dto);
  }

  setMilestone(actor: Actor, projectId: string, id: string, completed: boolean, client: Client) {
    return this.write(actor, projectId, client, 'milestones.set_state', 'milestone', async (tx) => {
      await this.mustExist(tx.milestone.count({ where: { id, projectId } }));
      return tx.milestone.update({ where: { id }, data: { completedAt: completed ? new Date() : null } });
    }, { completed });
  }

  private async mustExist(count: Promise<number>): Promise<void> {
    if (!(await count)) throw notFound();
  }

  private write(
    actor: Actor, projectId: string, client: Client, action: string, entityType: string,
    work: (tx: Tx) => Promise<{ id: string }>, after?: object,
  ) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      const { id } = await work(tx);
      await audit(tx, actor, client, { action, entityType, entityId: id, after });
      return { id };
    });
  }
}

@ApiTags('planning')
@ApiBearerAuth()
@Controller()
export class PlanningController {
  constructor(private readonly planning: PlanningService) {}

  @RequirePermission('projects.view') @Get('clients')
  clients(@CurrentActor() a: Actor) { return this.planning.clients(a); }

  @RequirePermission('projects.create') @Post('clients')
  createClient(@CurrentActor() a: Actor, @Body() dto: ClientDto, @ClientInfo() c: Client) { return this.planning.saveClient(a, null, dto, c); }

  @RequirePermission('projects.update') @Patch('clients/:clientId')
  updateClient(@CurrentActor() a: Actor, @Param('clientId', ParseUUIDPipe) id: string, @Body() dto: ClientDto, @ClientInfo() c: Client) {
    return this.planning.saveClient(a, id, dto, c);
  }

  @ProjectPermission('projects.view') @Get('projects/:id/plan')
  plan(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.planning.overview(a, p); }

  @ProjectPermission('projects.update') @Post('projects/:id/sites')
  addSite(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: SiteDto, @ClientInfo() c: Client) {
    return this.planning.saveSite(a, p, null, dto, c);
  }

  @ProjectPermission('projects.update') @Patch('projects/:id/sites/:siteId')
  editSite(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('siteId', ParseUUIDPipe) id: string, @Body() dto: SiteDto, @ClientInfo() c: Client) {
    return this.planning.saveSite(a, p, id, dto, c);
  }

  @ProjectPermission('projects.update') @Post('projects/:id/phases')
  addPhase(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: PhaseDto, @ClientInfo() c: Client) {
    return this.planning.savePhase(a, p, null, dto, c);
  }

  @ProjectPermission('projects.update') @Patch('projects/:id/phases/:phaseId')
  editPhase(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('phaseId', ParseUUIDPipe) id: string, @Body() dto: PhaseDto, @ClientInfo() c: Client) {
    return this.planning.savePhase(a, p, id, dto, c);
  }

  @ProjectPermission('projects.update') @Delete('projects/:id/phases/:phaseId') @HttpCode(204)
  async removePhase(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('phaseId', ParseUUIDPipe) id: string, @ClientInfo() c: Client) {
    await this.planning.removePhase(a, p, id, c);
  }

  @ProjectPermission('daily_reports.create') @Post('projects/:id/phases/:phaseId/measurements')
  propose(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('phaseId', ParseUUIDPipe) phase: string, @Body() dto: MeasurementDto, @ClientInfo() c: Client) {
    return this.planning.propose(a, p, phase, dto, c);
  }

  @ProjectPermission('projects.approve') @Post('projects/:id/measurements/:measurementId/decision') @HttpCode(200)
  decide(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('measurementId', ParseUUIDPipe) m: string, @Body() dto: DecisionDto, @ClientInfo() c: Client) {
    return this.planning.decide(a, p, m, dto, c);
  }

  @ProjectPermission('projects.update') @Post('projects/:id/milestones')
  addMilestone(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: MilestoneDto, @ClientInfo() c: Client) {
    return this.planning.saveMilestone(a, p, null, dto, c);
  }

  @ProjectPermission('projects.update') @Patch('projects/:id/milestones/:milestoneId')
  editMilestone(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('milestoneId', ParseUUIDPipe) id: string, @Body() dto: MilestoneDto, @ClientInfo() c: Client) {
    return this.planning.saveMilestone(a, p, id, dto, c);
  }

  @ProjectPermission('projects.update') @Post('projects/:id/milestones/:milestoneId/state') @HttpCode(200)
  milestoneState(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('milestoneId', ParseUUIDPipe) id: string, @Body() dto: MilestoneStateDto, @ClientInfo() c: Client) {
    return this.planning.setMilestone(a, p, id, dto.completed, c);
  }
}
