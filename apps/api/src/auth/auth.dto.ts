import {
  Equals,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { PASSWORD_RE } from '../common/password';

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class RegisterDto {
  @Transform(lower) @IsEmail({}, { message: 'EMAIL_INVALID' })
  email: string;

  /** від 3 до 20 символів: латиниця, цифри, _ */
  @Matches(/^[A-Za-z0-9_]{3,20}$/, { message: 'NICKNAME_INVALID' })
  nickname: string;

  /** дата народження, YYYY-MM-DD */
  @IsDateString({}, { message: 'BIRTHDATE_INVALID' })
  birthDate: string;

  @Matches(PASSWORD_RE, { message: 'PASSWORD_WEAK' })
  password: string;

  /** згода з правилами */
  @Equals(true, { message: 'TERMS_REQUIRED' })
  acceptTerms: boolean;

  @IsOptional() @IsIn(['uk', 'en'])
  language?: 'uk' | 'en';
}

export class LoginDto {
  @Transform(lower) @IsEmail({}, { message: 'EMAIL_INVALID' })
  email: string;

  @IsString() @MinLength(1) @MaxLength(100)
  password: string;
}

export class EmailDto {
  @Transform(lower) @IsEmail({}, { message: 'EMAIL_INVALID' })
  email: string;
}

export class TokenDto {
  @IsString() @MinLength(10)
  token: string;
}

export class RefreshDto {
  @IsString() @MinLength(10)
  refreshToken: string;
}

export class ResetPasswordDto {
  @IsString() @MinLength(10)
  token: string;

  @Matches(PASSWORD_RE, { message: 'PASSWORD_WEAK' })
  password: string;
}

export class UpdateProfileDto {
  @IsOptional() @Matches(/^[A-Za-z0-9_]{3,20}$/, { message: 'NICKNAME_INVALID' })
  nickname?: string;
  @IsOptional() @IsIn(['uk', 'en'])
  language?: 'uk' | 'en';
  @IsOptional() @IsString() @MaxLength(64)
  timezone?: string;
  @IsOptional() @IsBoolean()
  notifyEmail?: boolean;
  @IsOptional() @IsBoolean()
  notifyBets?: boolean;
  @IsOptional() @IsBoolean()
  notifySupport?: boolean;
}

export class ChangePasswordDto {
  @IsString()
  currentPassword: string;

  @Matches(PASSWORD_RE, { message: 'PASSWORD_WEAK' })
  newPassword: string;
}
