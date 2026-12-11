import { Body, Controller, Get, Global, Module, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, Min, ValidateIf } from 'class-validator';
import { ResponsibleService } from './responsible.service';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser } from '../common/auth.decorators';
import { PrismaService } from '../common/prisma.service';
import { assertPassword } from '../common/password';

class LimitsDto {
  /** добовий ліміт ставок, VC (null знімає) */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(1)
  dailyBetLimit?: number | null;
  /** тижневий ліміт ставок, VC (null знімає) */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(1)
  weeklyBetLimit?: number | null;
  /** місячний ліміт поповнення, VC (null знімає) */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(1)
  monthlyDepositLimit?: number | null;
  /** як часто нагадувати про сесію, хв (null вимикає) */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(5) @Max(600)
  sessionReminderMinutes?: number | null;
}

class TimeoutDto {
  @IsIn([1, 6, 12]) hours: number;
  @IsString() password: string;
}

class ExclusionDto {
  @IsIn([30, 90, 180, 365]) days: number;
  @IsString() password: string;
}

@ApiTags('Відповідальна гра')
@ApiBearerAuth()
@Controller('responsible')
export class ResponsibleController {
  constructor(
    private readonly svc: ResponsibleService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  view(@CurrentUser() u: AuthUser) {
    return this.svc.view(u.id);
  }

  @Put('limits')
  limits(@CurrentUser() u: AuthUser, @Body() dto: LimitsDto) {
    return this.svc.update(u.id, dto);
  }

  /** перерва від ставок на 1, 6 або 12 год, з підтвердженням паролем */
  @Post('timeout')
  async timeout(@CurrentUser() u: AuthUser, @Body() dto: TimeoutDto) {
    await assertPassword(this.prisma, u.id, dto.password);
    return this.svc.timeout(u.id, dto.hours);
  }

  /** самовиключення на 30/90/180/365 днів з підтвердженням паролем, достроково не скасовується */
  @Post('self-exclusion')
  async selfExclude(@CurrentUser() u: AuthUser, @Body() dto: ExclusionDto) {
    await assertPassword(this.prisma, u.id, dto.password);
    return this.svc.selfExclude(u.id, dto.days);
  }
}

@Global()
@Module({
  controllers: [ResponsibleController],
  providers: [ResponsibleService],
  exports: [ResponsibleService],
})
export class ResponsibleModule {}
