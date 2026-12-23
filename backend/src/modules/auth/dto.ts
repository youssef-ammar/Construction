import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsString, Length, Matches, MaxLength } from 'class-validator';
import { Optional } from '../../common/validation';

export const LANGUAGES = ['en', 'fr', 'ar'] as const;
export const normalizeEmail = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
export const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** 10 characters minimum with a letter and a digit. */
export function NewPassword(): PropertyDecorator {
  return (target, key) => {
    IsString()(target, key);
    Length(10, 128)(target, key);
    Matches(/(?=.*\p{L})(?=.*\d)/u, { message: `${String(key)} must contain a letter and a digit` })(target, key);
  };
}

export class LoginDto {
  @Transform(normalizeEmail) @IsEmail() email: string;
  @IsString() @Length(1, 128) password: string;
}
export class ForgotPasswordDto {
  @Transform(normalizeEmail) @IsEmail() email: string;
}
export class ResetPasswordDto {
  @IsString() @Length(20, 100) token: string;
  @NewPassword() password: string;
}
export class ChangePasswordDto {
  @IsString() @Length(1, 128) currentPassword: string;
  @NewPassword() newPassword: string;
}
export class UpdateProfileDto {
  @Optional() @Transform(trim) @IsString() @Length(1, 80) firstName?: string;
  @Optional() @Transform(trim) @IsString() @Length(1, 80) lastName?: string;
  @Optional() @IsString() @MaxLength(40) phone?: string;
  @Optional() @IsIn(LANGUAGES) language?: string;
}
