import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Prisma, TaskPriority, TaskStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsDateString, IsIn, IsInt, IsNumber, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { Authenticated, ProjectPermission } from '../../access/decorators';
import { Attachments, fileUpload, presentFile } from '../../common/attachments';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { optionalDay, toDay } from '../../common/dates';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { fullName, writableProject } from '../../common/lookups';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import type { Upload } from '../../common/storage';
import { Optional } from '../../common/validation';
import { trim } from '../auth/dto';
import { DONE, NEEDS_DEPENDENCIES, TASK_TRANSITIONS, createsCycle } from './rules';

const STATUSES = Object.keys(TASK_TRANSITIONS) as TaskStatus[];
const PRIORITIES: TaskPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
const present = (_: unknown, v: unknown) => v !== null && v !== undefined && v !== '';

export class TaskDto {
  @Transform(trim) @IsString() @Length(2, 200) title: string;
  @Optional() @IsString() @MaxLength(4000) description?: string;
  @ValidateIf(present) @IsUUID() phaseId?: string | null;
  @Optional() @IsIn(PRIORITIES) priority?: TaskPriority;
  @ValidateIf(present) @IsDateString() startDate?: string | null;
  @ValidateIf(present) @IsDateString() dueDate?: string | null;
  @Optional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100000) estimatedHours?: number;
  @Optional() @IsArray() @ArrayUnique() @ArrayMaxSize(30) @IsUUID(undefined, { each: true }) assigneeIds?: string[];
  @Optional() @IsArray() @ArrayUnique() @ArrayMaxSize(30) @IsUUID(undefined, { each: true }) dependencyIds?: string[];
}
export class UpdateTaskDto extends TaskDto {
  /** The version the editor loaded; a stale one is rejected instead of overwriting. */
  @Type(() => Number) @IsInt() version: number;
}
export class TaskStateDto {
  @Optional() @IsIn(STATUSES) status?: TaskStatus;
  @Optional() @Type(() => Number) @IsInt() @Min(0) @Max(100) progress?: number;
}
export class CommentDto {
  @Transform(trim) @IsString() @Length(1, 4000) body: string;
}

const INCLUDE = { assignees: { include: { user: true } }, dependencies: true } satisfies Prisma.TaskInclude;
type TaskRow = Prisma.TaskGetPayload<{ include: typeof INCLUDE }>;

export const presentTask = (t: TaskRow) => ({
  id: t.id, projectId: t.projectId, phaseId: t.phaseId, title: t.title, description: t.description, status: t.status,
  priority: t.priority, startDate: toDay(t.startDate), dueDate: toDay(t.dueDate), estimatedHours: t.estimatedHours.toNumber(),
  progress: t.progress, version: t.version,
  assignees: t.assignees.map((a) => ({ id: a.userId, name: fullName(a.user) })),
  dependencyIds: t.dependencies.map((d) => d.dependsOnId),
});

/** People who plan work see every task; everyone else sees only their own. */
export function taskVisibility(actor: Actor, projectId: string): Prisma.TaskWhereInput {
  const all = actor.access.can('tasks.assign', projectId) || actor.access.can('tasks.manage', projectId);
  return all ? { projectId } : { projectId, assignees: { some: { userId: actor.id } } };
}

@Injectable()
export class TasksService {
  constructor(private readonly db: Database, private readonly files: Attachments) {}

  list(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) =>
      (await tx.task.findMany({ where: taskVisibility(actor, projectId), include: INCLUDE, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }] })).map(presentTask),
    );
  }

  mine(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const rows = await tx.task.findMany({
        where: { assignees: { some: { userId: actor.id } }, status: { notIn: ['COMPLETED', 'CANCELLED'] }, project: { archivedAt: null } },
        include: { ...INCLUDE, project: true },
        orderBy: { dueDate: 'asc' },
      });
      return rows.filter((t) => actor.access.can('tasks.view', t.projectId)).map((t) => ({ ...presentTask(t), project: t.project.name }));
    });
  }

  options(actor: Actor, projectId: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const [users, phases] = await Promise.all([
        tx.user.findMany({ where: { id: { in: await this.team(tx, projectId) }, status: 'ACTIVE' }, orderBy: { lastName: 'asc' } }),
        tx.projectPhase.findMany({ where: { projectId }, orderBy: { sortOrder: 'asc' } }),
      ]);
      return { users: users.map((u) => ({ id: u.id, name: fullName(u) })), phases: phases.map((p) => ({ id: p.id, name: p.name })) };
    });
  }

  get(actor: Actor, projectId: string, id: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const task = await this.visible(tx, actor, projectId, id);
      const [comments, attachments, time, history] = await Promise.all([
        tx.taskComment.findMany({ where: { taskId: id }, include: { author: true }, orderBy: { createdAt: 'asc' } }),
        tx.attachment.findMany({ where: { taskId: id }, orderBy: { createdAt: 'asc' } }),
        tx.timesheetEntry.aggregate({ where: { taskId: id, timesheet: { status: 'APPROVED' } }, _sum: { hours: true, overtimeHours: true } }),
        tx.auditLog.findMany({ where: { entityType: 'task', entityId: id }, orderBy: { createdAt: 'asc' } }),
      ]);
      const actors = await tx.user.findMany({ where: { id: { in: history.flatMap((h) => (h.actorId ? [h.actorId] : [])) } } });
      const names = new Map(actors.map((u) => [u.id, fullName(u)]));
      return {
        ...presentTask(task),
        actualHours: (time._sum.hours?.toNumber() ?? 0) + (time._sum.overtimeHours?.toNumber() ?? 0),
        comments: comments.map((c) => ({ id: c.id, body: c.body, author: fullName(c.author), createdAt: c.createdAt })),
        attachments: attachments.map(presentFile),
        history: history.map((h) => ({ id: h.id, action: h.action, by: h.actorId ? names.get(h.actorId) ?? null : null, after: h.after, at: h.createdAt })),
      };
    });
  }

  create(actor: Actor, projectId: string, dto: TaskDto, client: Client) {
    this.assertDates(dto);
    return this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      const { assigneeIds = [], dependencyIds = [], ...fields } = dto;
      if (assigneeIds.length && !actor.access.can('tasks.assign', projectId)) throw forbidden();
      const task = await tx.task.create({ data: { ...this.data(fields), title: dto.title, companyId: actor.companyId, projectId, createdById: actor.id } });
      await this.link(tx, actor, projectId, task.id, fields.phaseId, assigneeIds, dependencyIds);
      await audit(tx, actor, client, { action: 'tasks.create', entityType: 'task', entityId: task.id, after: dto });
      return presentTask(await tx.task.findUniqueOrThrow({ where: { id: task.id }, include: INCLUDE }));
    });
  }

  update(actor: Actor, projectId: string, id: string, dto: UpdateTaskDto, client: Client) {
    this.assertDates(dto);
    return this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      const before = presentTask(await this.visible(tx, actor, projectId, id));
      // Editing the definition of a task is planning work, not progress reporting.
      if (!actor.access.can('tasks.assign', projectId)) throw forbidden();
      const { assigneeIds, dependencyIds, version, ...fields } = dto;
      const changed = await tx.task.updateMany({ where: { id, version }, data: { ...this.data(fields), version: { increment: 1 } } });
      if (!changed.count) throw conflict('VERSION_CONFLICT', 'Someone else changed this record. Reload and try again');
      await this.link(tx, actor, projectId, id, fields.phaseId, assigneeIds, dependencyIds);
      await audit(tx, actor, client, { action: 'tasks.update', entityType: 'task', entityId: id, before, after: dto });
      return presentTask(await tx.task.findUniqueOrThrow({ where: { id }, include: INCLUDE }));
    });
  }

  setState(actor: Actor, projectId: string, id: string, dto: TaskStateDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${id}::uuid FOR UPDATE`;
      const task = await this.visible(tx, actor, projectId, id);
      const next = dto.status && dto.status !== task.status ? dto.status : undefined;
      if (next) {
        if (!TASK_TRANSITIONS[task.status].includes(next)) throw conflict('INVALID_TRANSITION', `A task cannot go from ${task.status} to ${next}`);
        const assigned = task.assignees.some((a) => a.userId === actor.id);
        const approval = next === 'APPROVED' || task.status === 'APPROVED' || task.status === 'COMPLETED' || (task.status === 'PENDING_REVIEW' && next === 'IN_PROGRESS');
        if (approval && !actor.access.can('tasks.approve', projectId)) throw forbidden();
        if (next === 'APPROVED' && assigned) throw forbidden('OWN_REQUEST', 'Someone else must approve your own work');
        if (NEEDS_DEPENDENCIES.includes(next)) {
          const open = await tx.task.count({ where: { id: { in: task.dependencies.map((d) => d.dependsOnId) }, status: { notIn: [...DONE] } } });
          if (open) throw conflict('DEPENDENCY_OPEN', 'Finish the tasks this one depends on first');
        }
      }
      const status = next ?? task.status;
      const progress = DONE.includes(status) ? 100 : dto.progress;
      await tx.task.update({ where: { id }, data: { status: next, progress, version: { increment: 1 } } });
      await audit(tx, actor, client, {
        action: next ? 'tasks.set_status' : 'tasks.set_progress', entityType: 'task', entityId: id,
        before: { status: task.status, progress: task.progress }, after: { status, progress: progress ?? task.progress },
      });
      return presentTask(await tx.task.findUniqueOrThrow({ where: { id }, include: INCLUDE }));
    });
  }

  comment(actor: Actor, projectId: string, id: string, body: string) {
    return this.db.tenant(actor.companyId, async (tx) => {
      await writableProject(tx, projectId);
      await this.visible(tx, actor, projectId, id);
      const row = await tx.taskComment.create({ data: { companyId: actor.companyId, taskId: id, authorId: actor.id, body } });
      return { id: row.id };
    });
  }

  attach(actor: Actor, projectId: string, id: string, file: Upload | undefined) {
    return this.files.add(actor, { taskId: id, projectId }, file, async (tx) => {
      await writableProject(tx, projectId);
      await this.visible(tx, actor, projectId, id);
    });
  }

  download(actor: Actor, projectId: string, id: string, attachmentId: string) {
    return this.files.download(actor, { taskId: id, projectId }, attachmentId, (tx) => this.visible(tx, actor, projectId, id));
  }

  private async visible(tx: Tx, actor: Actor, projectId: string, id: string): Promise<TaskRow> {
    const task = await tx.task.findFirst({ where: { AND: [taskVisibility(actor, projectId), { id }] }, include: INCLUDE });
    if (!task) throw notFound();
    return task;
  }

  private assertDates(dto: TaskDto): void {
    if (dto.startDate && dto.dueDate && dto.dueDate < dto.startDate) throw badRequest('INVALID_DATES', 'The deadline is before the start date');
  }

  private data(fields: Partial<TaskDto>) {
    const { phaseId, startDate, dueDate, ...rest } = fields;
    return { ...rest, phaseId: phaseId === undefined ? undefined : phaseId || null, startDate: optionalDay(startDate), dueDate: optionalDay(dueDate) };
  }

  private async team(tx: Tx, projectId: string): Promise<string[]> {
    const [members, project] = await Promise.all([
      tx.projectMember.findMany({ where: { projectId } }),
      tx.project.findUniqueOrThrow({ where: { id: projectId } }),
    ]);
    return [...new Set([...members.map((m) => m.userId), project.managerId, project.supervisorId].filter((v): v is string => !!v))];
  }

  private async link(tx: Tx, actor: Actor, projectId: string, taskId: string, phaseId: string | null | undefined, assignees?: string[], dependencies?: string[]) {
    if (phaseId && !(await tx.projectPhase.count({ where: { id: phaseId, projectId } }))) throw badRequest('INVALID_REFERENCE', 'Choose a phase of this project');
    if (assignees) {
      const current = (await tx.taskAssignee.findMany({ where: { taskId } })).map((a) => a.userId);
      const changed = assignees.length !== current.length || assignees.some((a) => !current.includes(a));
      if (changed) {
        const team = await this.team(tx, projectId);
        if (assignees.some((a) => !team.includes(a))) throw badRequest('NOT_IN_TEAM', 'Assignees must be members of the project');
        await tx.taskAssignee.deleteMany({ where: { taskId } });
        await tx.taskAssignee.createMany({ data: assignees.map((userId) => ({ companyId: actor.companyId, taskId, userId })) });
      }
    }
    if (dependencies) {
      // Lock the project so two concurrent edits cannot build a cycle between them.
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
      if ((await tx.task.count({ where: { id: { in: dependencies }, projectId } })) !== dependencies.length) {
        throw badRequest('INVALID_REFERENCE', 'Dependencies must be tasks of this project');
      }
      const edges = new Map<string, string[]>();
      for (const e of await tx.taskDependency.findMany({ where: { task: { projectId }, taskId: { not: taskId } } })) {
        edges.set(e.taskId, [...(edges.get(e.taskId) ?? []), e.dependsOnId]);
      }
      if (createsCycle(taskId, dependencies, edges)) throw conflict('DEPENDENCY_CYCLE', 'These dependencies would form a loop');
      await tx.taskDependency.deleteMany({ where: { taskId } });
      await tx.taskDependency.createMany({ data: dependencies.map((dependsOnId) => ({ companyId: actor.companyId, taskId, dependsOnId })) });
    }
  }
}

@ApiTags('tasks')
@ApiBearerAuth()
@Controller()
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Authenticated() @Get('me/tasks')
  mine(@CurrentActor() a: Actor) { return this.tasks.mine(a); }

  @ProjectPermission('tasks.view') @Get('projects/:id/tasks')
  list(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.tasks.list(a, p); }

  @ProjectPermission('tasks.create') @Get('projects/:id/task-options')
  options(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string) { return this.tasks.options(a, p); }

  @ProjectPermission('tasks.create') @Post('projects/:id/tasks')
  create(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Body() dto: TaskDto, @ClientInfo() c: Client) {
    return this.tasks.create(a, p, dto, c);
  }

  @ProjectPermission('tasks.view') @Get('projects/:id/tasks/:taskId')
  get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('taskId', ParseUUIDPipe) t: string) { return this.tasks.get(a, p, t); }

  @ProjectPermission('tasks.update') @Patch('projects/:id/tasks/:taskId')
  update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('taskId', ParseUUIDPipe) t: string, @Body() dto: UpdateTaskDto, @ClientInfo() c: Client) {
    return this.tasks.update(a, p, t, dto, c);
  }

  @ProjectPermission('tasks.update') @Post('projects/:id/tasks/:taskId/state') @HttpCode(200)
  state(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('taskId', ParseUUIDPipe) t: string, @Body() dto: TaskStateDto, @ClientInfo() c: Client) {
    return this.tasks.setState(a, p, t, dto, c);
  }

  @ProjectPermission('tasks.view') @Post('projects/:id/tasks/:taskId/comments')
  comment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('taskId', ParseUUIDPipe) t: string, @Body() dto: CommentDto) {
    return this.tasks.comment(a, p, t, dto.body);
  }

  @ProjectPermission('tasks.update') @Post('projects/:id/tasks/:taskId/attachments') @UseInterceptors(fileUpload())
  attach(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('taskId', ParseUUIDPipe) t: string, @UploadedFile() file?: Express.Multer.File) {
    return this.tasks.attach(a, p, t, file);
  }

  @ProjectPermission('tasks.view') @Get('projects/:id/tasks/:taskId/attachments/:attachmentId')
  download(
    @CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) p: string, @Param('taskId', ParseUUIDPipe) t: string,
    @Param('attachmentId', ParseUUIDPipe) f: string,
  ): Promise<StreamableFile> {
    return this.tasks.download(a, p, t, f);
  }
}
