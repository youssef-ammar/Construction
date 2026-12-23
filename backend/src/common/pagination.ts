import { Type } from 'class-transformer';
import { IsIn, IsInt, IsString, Max, MaxLength, Min } from 'class-validator';
import { Optional } from './validation';

export class PageQuery {
  @Optional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @Optional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize: number = 25;
  @Optional() @IsString() @MaxLength(100) search?: string;
  @Optional() @IsString() sort?: string;
  @Optional() @IsIn(['asc', 'desc']) order: 'asc' | 'desc' = 'asc';
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const paging = (q: PageQuery) => ({ skip: (q.page - 1) * q.pageSize, take: q.pageSize });

export const sortField = <T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T =>
  allowed.find((a) => a === value) ?? fallback;
