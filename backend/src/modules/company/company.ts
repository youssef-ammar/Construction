import { Body, Controller, Delete, Get, Header, HttpCode, Injectable, Param, ParseUUIDPipe, Patch, Post, Put, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Company } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsNumber, IsString, IsTimeZone, Length, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { Authenticated, RequirePermission } from '../../access/decorators';
import { audit } from '../../common/audit';
import { Database } from '../../common/database/database';
import { conflict } from '../../common/errors';
import { Actor, Client, ClientInfo, CurrentActor } from '../../common/request';
import { Storage } from '../../common/storage';
import { imageUpload } from '../auth/auth.controller';
import { LANGUAGES, trim } from '../auth/dto';
import { Optional } from '../../common/validation';

export class UpdateCompanyDto {
  @Optional() @Transform(trim) @IsString() @Length(2, 150) name?: string;
  @Optional() @IsString() @MaxLength(500) address?: string;
  @Optional() @IsString() @MaxLength(40) phone?: string;
  @ValidateIf((_, v) => v !== undefined && v !== '') @IsEmail() email?: string;
  @Optional() @IsString() @MaxLength(60) taxId?: string;
  @Optional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @Optional() @IsTimeZone() timezone?: string;
  @Optional() @IsIn(LANGUAGES) language?: string;
  @Optional() @IsInt() @Min(1) @Max(12) fiscalYearStartMonth?: number;
  @Optional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) defaultTaxRate?: number;
}
export class DepartmentDto {
  @Transform(trim) @IsString() @Length(2, 100) name: string;
}

const present = (c: Company) => ({
  id: c.id, name: c.name, address: c.address, phone: c.phone, email: c.email, taxId: c.taxId,
  currency: c.currency, timezone: c.timezone, language: c.language,
  fiscalYearStartMonth: c.fiscalYearStartMonth, defaultTaxRate: c.defaultTaxRate.toNumber(), hasLogo: !!c.logoKey,
});

@Injectable()
export class CompanyService {
  constructor(private readonly db: Database, private readonly storage: Storage) {}

  private load(actor: Actor) {
    return this.db.tenant(actor.companyId, (tx) => tx.company.findUniqueOrThrow({ where: { id: actor.companyId } }));
  }

  async get(actor: Actor) {
    return present(await this.load(actor));
  }

  update(actor: Actor, dto: UpdateCompanyDto, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const before = present(await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } }));
      const after = present(await tx.company.update({ where: { id: actor.companyId }, data: dto }));
      await audit(tx, actor, client, { action: 'company.update', entityType: 'company', entityId: actor.companyId, before, after });
      return after;
    });
  }

  async setLogo(actor: Actor, file: { buffer: Buffer } | undefined, client: Client): Promise<void> {
    const key = await this.storage.saveImage(actor.companyId, file);
    const previous = await this.db.tenant(actor.companyId, async (tx) => {
      const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId } });
      await tx.company.update({ where: { id: actor.companyId }, data: { logoKey: key } });
      await audit(tx, actor, client, { action: 'company.update_logo', entityType: 'company', entityId: actor.companyId });
      return company.logoKey;
    });
    await this.storage.remove(previous);
  }

  async logo(actor: Actor) {
    return this.storage.read((await this.load(actor)).logoKey);
  }

  departments(actor: Actor) {
    return this.db.tenant(actor.companyId, async (tx) =>
      (await tx.department.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { users: true } } } }))
        .map((d) => ({ id: d.id, name: d.name, users: d._count.users })),
    );
  }

  createDepartment(actor: Actor, name: string, client: Client) {
    return this.db.tenant(actor.companyId, async (tx) => {
      const d = await tx.department.create({ data: { companyId: actor.companyId, name } });
      await audit(tx, actor, client, { action: 'departments.create', entityType: 'department', entityId: d.id, after: { name } });
      return { id: d.id, name: d.name, users: 0 };
    });
  }

  async renameDepartment(actor: Actor, id: string, name: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const before = await tx.department.findUniqueOrThrow({ where: { id } });
      await tx.department.update({ where: { id }, data: { name } });
      await audit(tx, actor, client, { action: 'departments.update', entityType: 'department', entityId: id, before: { name: before.name }, after: { name } });
    });
  }

  async removeDepartment(actor: Actor, id: string, client: Client): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const d = await tx.department.findUniqueOrThrow({ where: { id }, include: { _count: { select: { users: true } } } });
      if (d._count.users) throw conflict('DEPARTMENT_IN_USE', 'Move its users to another department first');
      await tx.department.delete({ where: { id } });
      await audit(tx, actor, client, { action: 'departments.delete', entityType: 'department', entityId: id, before: { name: d.name } });
    });
  }
}

@ApiTags('company')
@ApiBearerAuth()
@Controller()
export class CompanyController {
  constructor(private readonly company: CompanyService) {}

  @RequirePermission('company.view') @Get('company')
  get(@CurrentActor() a: Actor) { return this.company.get(a); }

  @RequirePermission('company.update') @Patch('company')
  update(@CurrentActor() a: Actor, @Body() dto: UpdateCompanyDto, @ClientInfo() c: Client) { return this.company.update(a, dto, c); }

  @RequirePermission('company.update') @Put('company/logo') @HttpCode(204) @UseInterceptors(imageUpload())
  setLogo(@CurrentActor() a: Actor, @ClientInfo() c: Client, @UploadedFile() file?: Express.Multer.File) { return this.company.setLogo(a, file, c); }

  /** Every member of a company may see its logo. */
  @Authenticated() @Get('company/logo') @Header('Cache-Control', 'private, no-cache')
  async logo(@CurrentActor() a: Actor) {
    const { data, mime } = await this.company.logo(a);
    return new StreamableFile(data, { type: mime });
  }

  @RequirePermission('departments.view') @Get('departments')
  departments(@CurrentActor() a: Actor) { return this.company.departments(a); }

  @RequirePermission('departments.manage') @Post('departments')
  create(@CurrentActor() a: Actor, @Body() dto: DepartmentDto, @ClientInfo() c: Client) { return this.company.createDepartment(a, dto.name, c); }

  @RequirePermission('departments.manage') @Patch('departments/:id') @HttpCode(204)
  rename(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DepartmentDto, @ClientInfo() c: Client) {
    return this.company.renameDepartment(a, id, dto.name, c);
  }

  @RequirePermission('departments.manage') @Delete('departments/:id') @HttpCode(204)
  remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @ClientInfo() c: Client) { return this.company.removeDepartment(a, id, c); }
}
