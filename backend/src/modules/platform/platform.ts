import { Body, Controller, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, Matches } from 'class-validator';
import { PlatformAdmin } from '../../access/decorators';
import { OWNER_ROLE } from '../../access/role-templates';
import { audit } from '../../common/audit';
import { Database } from '../../common/database/database';
import { conflict } from '../../common/errors';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { normalizeEmail, trim } from '../auth/dto';
import { PasswordLinks } from '../auth/password-reset';
import { hashPassword, randomToken } from '../auth/passwords';
import { syncSystemRoles } from './provisioning';

export class CreateCompanyDto {
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @Matches(/^[A-Z]{3}$/) currency: string;
  @Transform(normalizeEmail) @IsEmail() ownerEmail: string;
  @Transform(trim) @IsString() @Length(1, 80) ownerFirstName: string;
  @Transform(trim) @IsString() @Length(1, 80) ownerLastName: string;
}

/** Tenant administration. Exposes company names and status only, never business data. */
@Injectable()
export class PlatformService {
  constructor(private readonly db: Database, private readonly links: PasswordLinks) {}

  list() {
    return this.db.system(async (tx) =>
      (await tx.company.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { users: true } } } }))
        .map((c) => ({ id: c.id, name: c.name, currency: c.currency, status: c.status, users: c._count.users, createdAt: c.createdAt })),
    );
  }

  async create(actor: Actor, dto: CreateCompanyDto, client: Client) {
    const passwordHash = await hashPassword(randomToken());
    const { id, mail } = await this.db.system(async (tx) => {
      const company = await tx.company.create({ data: { name: dto.name, currency: dto.currency } });
      const roles = await syncSystemRoles(tx, company.id);
      const owner = await tx.user.create({
        data: { companyId: company.id, email: dto.ownerEmail, firstName: dto.ownerFirstName, lastName: dto.ownerLastName, passwordHash },
      });
      await tx.userRole.create({ data: { companyId: company.id, userId: owner.id, roleId: roles.get(OWNER_ROLE) as string } });
      await audit(tx, actor, client, { action: 'platform.create_company', entityType: 'company', entityId: company.id, after: { name: dto.name } });
      return { id: company.id, mail: await this.links.issue(tx, owner, 'invite') };
    });
    return { id, invitationSent: await this.links.send(mail) };
  }

  async setStatus(actor: Actor, id: string, status: 'ACTIVE' | 'SUSPENDED', client: Client): Promise<void> {
    if (id === actor.companyId) throw conflict('OWN_COMPANY', 'You cannot suspend your own company');
    await this.db.system(async (tx) => {
      await tx.company.update({ where: { id }, data: { status } });
      await audit(tx, actor, client, { action: 'platform.set_company_status', entityType: 'company', entityId: id, after: { status } });
    });
  }
}

@ApiTags('platform')
@ApiBearerAuth()
@Controller('platform/companies')
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @PlatformAdmin() @Get()
  list() { return this.platform.list(); }

  @PlatformAdmin() @Post()
  create(@CurrentActor() a: Actor, @Body() dto: CreateCompanyDto, @ClientInfo() c: Client) { return this.platform.create(a, dto, c); }

  @PlatformAdmin() @Post(':id/suspend') @HttpCode(204)
  suspend(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.platform.setStatus(a, id, 'SUSPENDED', c); }

  @PlatformAdmin() @Post(':id/activate') @HttpCode(204)
  activate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.platform.setStatus(a, id, 'ACTIVE', c); }
}
