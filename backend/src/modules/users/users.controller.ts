import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../access/decorators';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { CreateUserDto, SetAccessDto, SetOverridesDto, SetRolesDto, UpdateUserDto, UserQuery } from './dto';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @RequirePermission('users.view') @Get()
  list(@CurrentActor() a: Actor, @Query() q: UserQuery) { return this.users.list(a, q); }

  @RequirePermission('users.view') @Get(':id')
  get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.users.get(a, id); }

  @RequirePermission('users.create') @Post()
  create(@CurrentActor() a: Actor, @Body() dto: CreateUserDto, @ClientInfo() c: Client) { return this.users.create(a, dto, c); }

  @RequirePermission('users.update') @Patch(':id')
  update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @ClientInfo() c: Client) {
    return this.users.update(a, id, dto, c);
  }

  @RequirePermission('users.manage') @Post(':id/activate') @HttpCode(200)
  activate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) {
    return this.users.setStatus(a, id, 'ACTIVE', c);
  }

  @RequirePermission('users.manage') @Post(':id/deactivate') @HttpCode(200)
  deactivate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) {
    return this.users.setStatus(a, id, 'DISABLED', c);
  }

  @RequirePermission('users.manage') @Post(':id/password-link') @HttpCode(200)
  passwordLink(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) {
    return this.users.resendInvitation(a, id, c);
  }

  @RequirePermission('users.manage') @Delete(':id/sessions') @HttpCode(204)
  revokeSessions(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) {
    return this.users.revokeSessions(a, id, c);
  }

  @RequirePermission('users.assign') @Put(':id/roles')
  setRoles(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetRolesDto, @ClientInfo() c: Client) {
    return this.users.setRoles(a, id, dto.roleIds, c);
  }

  @RequirePermission('permissions.manage') @Get(':id/access')
  access(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.users.access(a, id); }

  @RequirePermission('permissions.manage') @Put(':id/access') @HttpCode(204)
  setAccess(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetAccessDto, @ClientInfo() c: Client) {
    return this.users.setAccess(a, id, dto, c);
  }

  @RequirePermission('permissions.manage') @Get(':id/overrides')
  overrides(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.users.overrides(a, id); }

  @RequirePermission('permissions.manage') @Put(':id/overrides') @HttpCode(204)
  setOverrides(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetOverridesDto, @ClientInfo() c: Client) {
    return this.users.setOverrides(a, id, dto, c);
  }
}
