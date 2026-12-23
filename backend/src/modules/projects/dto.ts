import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsString, IsUUID, Length, Matches, MaxLength, ValidateIf } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { trim } from '../auth/dto';
import { Optional } from '../../common/validation';

export const PROJECT_STATUSES = ['PLANNING', 'PENDING_APPROVAL', 'ACTIVE', 'ON_HOLD', 'DELAYED', 'COMPLETED', 'CANCELLED'] as const;
export type ProjectStatusValue = (typeof PROJECT_STATUSES)[number];

/** Money travels as a decimal string so it is never rounded through floating point. */
const MONEY = /^\d{1,15}(\.\d{1,3})?$/;
const present = (_: unknown, v: unknown) => v !== null && v !== undefined && v !== '';

export class ProjectQuery extends PageQuery {
  @Optional() @IsIn(PROJECT_STATUSES) status?: ProjectStatusValue;
  @Optional() @IsIn(['true', 'false']) archived?: 'true' | 'false';
}
export class ProjectDto {
  @ValidateIf(present) @IsUUID() clientId?: string | null;
  @ValidateIf(present) @IsUUID() supervisorId?: string | null;
  @Optional() @IsString() @MaxLength(80) projectType?: string;
  @Transform(trim) @IsString() @Length(1, 40) reference: string;
  @Transform(trim) @IsString() @Length(2, 150) name: string;
  @Optional() @IsString() @MaxLength(4000) description?: string;
  @Optional() @IsString() @MaxLength(300) location?: string;
  @ValidateIf(present) @IsUUID() managerId?: string | null;
  @ValidateIf(present) @IsDateString() startDate?: string | null;
  @ValidateIf(present) @IsDateString() expectedEndDate?: string | null;
  @Optional() @Matches(MONEY) contractValue?: string;
  @Optional() @Matches(MONEY) initialBudget?: string;
}
export class UpdateProjectDto {
  @ValidateIf(present) @IsUUID() clientId?: string | null;
  @ValidateIf(present) @IsUUID() supervisorId?: string | null;
  @Optional() @IsString() @MaxLength(80) projectType?: string;
  @Optional() @Transform(trim) @IsString() @Length(1, 40) reference?: string;
  @Optional() @Transform(trim) @IsString() @Length(2, 150) name?: string;
  @Optional() @IsString() @MaxLength(4000) description?: string;
  @Optional() @IsString() @MaxLength(300) location?: string;
  @Optional() @IsIn(PROJECT_STATUSES) status?: ProjectStatusValue;
  @ValidateIf(present) @IsUUID() managerId?: string | null;
  @ValidateIf(present) @IsDateString() startDate?: string | null;
  @ValidateIf(present) @IsDateString() expectedEndDate?: string | null;
  @Optional() @Matches(MONEY) contractValue?: string;
  @Optional() @Matches(MONEY) initialBudget?: string;
}
export class AddMemberDto {
  @IsUUID() userId: string;
  @IsUUID() roleId: string;
}
