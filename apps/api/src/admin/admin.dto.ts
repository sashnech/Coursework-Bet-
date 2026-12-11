import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Role } from '@prisma/client';

export class TotalInputDto {
  @IsNumber() line: number;
  @IsNumber() @Min(1.01) over: number;
  @IsNumber() @Min(1.01) under: number;
}

/** ручне створення події, основні коефіцієнти задає адмін */
export class CreateEventDto {
  @IsUUID() sportId: string;
  /** існуючий турнір або назва нового */
  @IsOptional() @IsUUID() tournamentId?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) tournamentName?: string;
  @IsString() @MinLength(1) @MaxLength(80) home: string;
  @IsString() @MinLength(1) @MaxLength(80) away: string;
  @IsDateString() startsAt: string;
  /** кіберспорт: формат серії */
  @IsOptional() @IsIn([1, 3, 5]) bestOf?: number;
  /** коефіцієнти основного ринку: HOME, DRAW (лише футбол), AWAY */
  @IsNumber() @Min(1.01) homeOdds: number;
  @IsOptional() @IsNumber() @Min(1.01) drawOdds?: number;
  @IsNumber() @Min(1.01) awayOdds: number;
  @IsOptional() @ValidateNested() @Type(() => TotalInputDto) total?: TotalInputDto;
}

export class UpdateEventDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) home?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) away?: string;
  @IsOptional() @IsDateString() startsAt?: string;
}

export class UpdateMarketDto {
  @IsOptional() @IsIn(['OPEN', 'SUSPENDED']) status?: 'OPEN' | 'SUSPENDED';
  /** маржа ринку (частка, 0.06 = 6 %); null = успадкувати */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(0) @Max(0.3) margin?: number | null;
  @IsOptional() @IsBoolean() autoPricing?: boolean;
}

export class SetOddsDto {
  /** outcomeId -> новий коефіцієнт */
  @IsObject() odds: Record<string, number>;
}

export class ResultDto {
  @IsInt() @Min(0) @Max(99) scoreHome: number;
  @IsInt() @Min(0) @Max(99) scoreAway: number;
}

export class MarginDto {
  @ValidateIf((_, v) => v !== null) @IsNumber() @Min(0) @Max(0.3) margin: number | null;
}

export class SettingsDto {
  @IsOptional() @IsNumber() @Min(0) @Max(0.3) margin?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1) pricingAlpha?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(0.5) pricingMaxShift?: number;
  @IsOptional() @IsNumber() @Min(1) pricingVolumeThreshold?: number;
  @IsOptional() @IsNumber() @Min(1) maxWin?: number;
  @IsOptional() @IsNumber() @Min(0.01) minStake?: number;
  @IsOptional() @IsInt() @Min(2) @Max(20) maxSelections?: number;
  @IsOptional() @IsNumber() @Min(0) dailyBonus?: number;
  @IsOptional() @IsNumber() @Min(0) welcomeBonus?: number;
  @IsOptional() @IsBoolean() autoConfirmResults?: boolean;
}

export class RoleDto {
  @IsEnum(Role) role: Role;
}

