import { Body, Controller, Delete, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ArrayUnique, IsArray, IsIn, IsString, Length, MaxLength } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { ACTIONS, MODULES, PERMISSIONS, Permission, isCompanyOnly, isPermission } from '../../access/catalog';
import { Authenticated, RequirePermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database, Tx } from '../../common/database/database';
import { badRequest, conflict, forbidden, notFound } from '../../common/errors';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { trim } from '../auth/dto';
import { Optional } from '../../common/validation';

export class CreateRoleDto {
  @Transform(trim) @IsString() @Length(2, 60) name: string;
  @Optional() @IsString() @MaxLength(300) description?: string;
  @IsIn(['COMPANY', 'PROJECT']) scope: 'COMPANY' | 'PROJECT';
  @IsArray() @ArrayUnique() @IsIn(PERMISSIONS, { each: true }) permissions: Permission[];
}
export class UpdateRoleDto {
  @Optional() @Transform(trim) @IsString() @Length(2, 60) name?: string;
  @Optional() @IsString() @MaxLength(300) description?: string;
  @Optional() @IsArray() @ArrayUnique() @IsIn(PERMISSIONS, { each: true }) permissions?: Permission[];
}

const WITH_PERMISSIONS = { permissions: true, _count: { select: { users: true, members: true } } } satisfies Prisma.RoleInclude;
type RoleRow = Prisma.RoleGetPayload<{ include: typeof WITH_PERMISSIONS }>;
const present = (r: RoleRow) => ({
  id: r.id, key: r.key, name: r.name, description: r.description, scope: r.scope, isSystem: r.isSystem,
  permissions: r.permissions.map((p) => p.permission).sort(),
  assignments: r._count.users + r._count.members,
});

@Injectable()
export class RolesService {
  constructor(private readonly db: Database) {}

  list(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) =>
      (await tx.role.findMany({ include: WITH_PERMISSIONS, orderBy: [{ isSystem: 'desc' }, { name: 'asc' }] })).map(present),
    );
  }

  create(actor: Actor, dto: CreateRoleDto, client: Client) {
    this.assertGrantable(actor, dto.permissions, dto.scope);
    return this.db.tenant(actor.companyId, async (tx) => {
      const { permissions, ...fields } = dto;
      const role = await tx.role.create({ data: { ...fields, companyId: actor.companyId, key: `custom_${randomUUID()}` } });
      await this.writePermissions(tx, actor.companyId, role.id, permissions);
      await audit(tx, actor, client, { action: 'roles.create', entityType: 'role', entityId: role.id, after: dto });
      return present(await this.find(tx, role.id));
    });
  }

  update(actor: Actor, id: string, dto: UpdateRoleDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = present(await this.editable(tx, actor, id));
      const { permissions, ...fields } = dto;
      if (permissions) {
        this.assertGrantable(actor, permissions, before.scope);
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        await this.writePermissions(tx, actor.companyId, id, permissions);
      }
      await tx.role.update({ where: { id }, data: fields });
      await audit(tx, actor, client, { action: 'roles.update', entityType: 'role', entityId: id, before, after: dto });
      return present(await this.find(tx, id));
    });
  }

  async remove(actor: Actor, id: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const role = present(await this.editable(tx, actor, id));
      if (role.assignments) throw conflict('ROLE_IN_USE', 'Unassign this role before deleting it');
      await tx.role.delete({ where: { id } });
      await audit(tx, actor, client, { action: 'roles.delete', entityType: 'role', entityId: id, before: role });
    });
  }

  private async find(tx: Tx, id: string): Promise<RoleRow> {
    const role = await tx.role.findUnique({ where: { id }, include: WITH_PERMISSIONS });
    if (!role) throw notFound();
    return role;
  }

  private async editable(tx: Tx, actor: Actor, id: string): Promise<RoleRow> {
    const role = await this.find(tx, id);
    if (role.isSystem) throw conflict('SYSTEM_ROLE', 'System roles cannot be changed; create a custom role');
    this.assertGrantable(actor, role.permissions.map((p) => p.permission).filter(isPermission), role.scope);
    return role;
  }

  private assertGrantable(actor: Actor, permissions: Permission[], scope: 'COMPANY' | 'PROJECT'): void {
    if (scope === 'PROJECT' && permissions.some(isCompanyOnly)) {
      throw badRequest('NOT_PROJECT_PERMISSION', 'A project role cannot contain company administration permissions');
    }
    if (!permissions.every((p) => actor.access.holdsEverywhere(p))) {
      throw forbidden('ESCALATION', 'You cannot grant a permission you do not hold');
    }
  }

  private async writePermissions(tx: Tx, companyId: string, roleId: string, permissions: Permission[]): Promise<void> {
    await tx.rolePermission.createMany({ data: permissions.map((permission) => ({ companyId, roleId, permission })) });
  }
}

@ApiTags('roles')
@ApiBearerAuth()
@Controller()
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Authenticated() @Get('permissions')
  catalog() { return { modules: MODULES, actions: ACTIONS, permissions: PERMISSIONS }; }

  @RequirePermission('roles.view') @Get('roles')
  list(@CurrentActor() a: Actor) { return this.roles.list(a); }

  @RequirePermission('roles.manage') @Post('roles')
  create(@CurrentActor() a: Actor, @Body() dto: CreateRoleDto, @ClientInfo() c: Client) { return this.roles.create(a, dto, c); }

  @RequirePermission('roles.manage') @Patch('roles/:id')
  update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto, @ClientInfo() c: Client) {
    return this.roles.update(a, id, dto, c);
  }

  @RequirePermission('roles.manage') @Delete('roles/:id') @HttpCode(204)
  remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.roles.remove(a, id, c); }
}
