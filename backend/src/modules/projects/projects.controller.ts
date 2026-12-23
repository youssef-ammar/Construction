import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Authenticated, ProjectPermission, RequirePermission } from '../../access/decorators';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { AddMemberDto, ProjectDto, ProjectQuery, UpdateProjectDto } from './dto';
import { ProjectsService } from './projects.service';

@ApiTags('projects')
@ApiBearerAuth()
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  /** Open to any signed-in user: the query itself returns only the projects they may view. */
  @Authenticated() @Get()
  list(@CurrentActor() a: Actor, @Query() q: ProjectQuery) { return this.projects.list(a, q); }

  @RequirePermission('projects.create') @Post()
  create(@CurrentActor() a: Actor, @Body() dto: ProjectDto, @ClientInfo() c: Client) { return this.projects.create(a, dto, c); }

  @ProjectPermission('projects.view') @Get(':id')
  get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.projects.get(a, id); }

  @ProjectPermission('projects.update') @Patch(':id')
  update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProjectDto, @ClientInfo() c: Client) {
    return this.projects.update(a, id, dto, c);
  }

  @ProjectPermission('projects.delete') @Post(':id/archive') @HttpCode(200)
  archive(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.projects.setArchived(a, id, true, c); }

  @ProjectPermission('projects.delete') @Post(':id/restore') @HttpCode(200)
  restore(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.projects.setArchived(a, id, false, c); }

  @ProjectPermission('projects.view') @Get(':id/members')
  members(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.projects.members(a, id); }

  @ProjectPermission('projects.assign') @Get(':id/member-options')
  options(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) { return this.projects.memberOptions(a, id); }

  @ProjectPermission('projects.assign') @Post(':id/members') @HttpCode(204)
  add(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddMemberDto, @ClientInfo() c: Client) {
    return this.projects.addMember(a, id, dto, c);
  }

  @ProjectPermission('projects.assign') @Delete(':id/members/:memberId') @HttpCode(204)
  remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('memberId', ParseUUIDPipe) memberId: string, @ClientInfo() c: Client) {
    return this.projects.removeMember(a, id, memberId, c);
  }
}
