import { ValidateIf } from 'class-validator';

/** The field may be omitted. Unlike IsOptional, an explicit null is still validated (and rejected). */
export const Optional = (): PropertyDecorator => ValidateIf((_, value) => value !== undefined);
