import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Module,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { BetStatus, BetType } from '@prisma/client';
import { BetsService } from './bets.service';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser } from '../common/auth.decorators';

class SelectionDto {
  @IsUUID() outcomeId: string;
  @IsNumber() @Min(1.01) odds: number;
}

class PlaceBetDto {
  @IsEnum(BetType) type: BetType;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) stake: number;
  @ValidateNested({ each: true }) @Type(() => SelectionDto)
  @ArrayMinSize(1) @ArrayMaxSize(20)
  selections: SelectionDto[];
  @IsOptional() @IsBoolean() acceptOddsChanges?: boolean;
}

const date = (s?: string) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s) : undefined);

@ApiTags('Ставки')
@ApiBearerAuth()
@Controller('bets')
export class BetsController {
  constructor(private readonly bets: BetsService) {}

  @Post()
  place(@CurrentUser() u: AuthUser, @Body() dto: PlaceBetDto) {
    return this.bets.place(u.id, dto);
  }

  /** історія ставок з фільтрами за статусом, типом і періодом */
  @Get()
  list(
    @CurrentUser() u: AuthUser,
    @Query('status') status?: BetStatus,
    @Query('type') type?: BetType,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
  ) {
    return this.bets.list(u.id, {
      status: status || undefined,
      type: type || undefined,
      from: date(from),
      to: date(to),
      page: Math.max(1, page),
      pageSize: 20,
    });
  }

  @Get('stats')
  stats(@CurrentUser() u: AuthUser, @Query('from') from?: string, @Query('to') to?: string) {
    return this.bets.stats(u.id, date(from), date(to));
  }

  @Get(':id')
  one(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bets.one(u.id, id);
  }
}

@Module({ controllers: [BetsController], providers: [BetsService], exports: [BetsService] })
export class BetsModule {}
