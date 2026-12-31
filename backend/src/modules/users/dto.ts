import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsEmail, IsIn, IsString, IsUUID, Length, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { PERMISSIONS, Permission } from '../../access/catalog';
import { PAGES, Page } from '../../access/pages';
import { PageQuery } from '../../common/pagination';
import { LANGUAGES, normalizeEmail, trim } from '../auth/dto';
import { Optional } from '../../common/validation';

export class UserQuery extends PageQuery {
  @Optional() @IsIn(['ACTIVE', 'DISABLED']) status?: 'ACTIVE' | 'DISABLED';
}
export class CreateUserDto {
  @Transform(normalizeEmail) @IsEmail() email: string;
  @Transform(trim) @IsString() @Length(1, 80) firstName: string;
  @Transform(trim) @IsString() @Length(1, 80) lastName: string;
  @Optional() @IsString() @MaxLength(40) phone?: string;
  @Optional() @IsIn(LANGUAGES) language?: string;
  @Optional() @IsUUID() departmentId?: string;
  @IsArray() @ArrayUnique() @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) roleIds: string[];
}
export class UpdateUserDto {
  @Optional() @Transform(trim) @IsString() @Length(1, 80) firstName?: string;
  @Optional() @Transform(trim) @IsString() @Length(1, 80) lastName?: string;
  @Optional() @IsString() @MaxLength(40) phone?: string;
  @ValidateIf((_, v) => v !== null && v !== undefined) @IsUUID() departmentId?: string | null;
}
export class SetRolesDto {
  @IsArray() @ArrayUnique() @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) roleIds: string[];
}
export class OverrideDto {
  @IsIn(PERMISSIONS) permission: Permission;
  @IsIn(['ALLOW', 'DENY']) effect: 'ALLOW' | 'DENY';
  @ValidateIf((_, v) => v !== null && v !== undefined) @IsUUID() projectId?: string | null;
}
export class SetOverridesDto {
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => OverrideDto) overrides: OverrideDto[];
}
export class PageAccessDto {
  @IsIn(PAGES) page: Page;
  @IsBoolean() amounts: boolean;
}
export class SetAccessDto {
  @IsArray() @ArrayMaxSize(PAGES.length) @ArrayUnique((p: PageAccessDto) => p.page) @ValidateNested({ each: true }) @Type(() => PageAccessDto) pages: PageAccessDto[];
}
