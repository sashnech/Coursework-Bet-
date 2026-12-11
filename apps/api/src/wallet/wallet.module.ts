import { Controller, Get, Global, Module, ParseIntPipe, Post, Query, DefaultValuePipe } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TransactionType } from '@prisma/client';
import { WalletService } from './wallet.service';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser } from '../common/auth.decorators';

@ApiTags('Гаманець')
@ApiBearerAuth()
@Controller('wallet')
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  /** баланс, сума в нерозрахованих ставках, стан щоденного бонусу */
  @Get()
  summary(@CurrentUser() u: AuthUser) {
    return this.wallet.summary(u.id);
  }

  /** історія фінансових операцій */
  @Get('transactions')
  transactions(
    @CurrentUser() u: AuthUser,
    @Query('type') type?: TransactionType,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
  ) {
    return this.wallet.transactions(u.id, type || undefined, Math.max(1, page));
  }

  @Post('daily-bonus')
  dailyBonus(@CurrentUser() u: AuthUser) {
    return this.wallet.claimDailyBonus(u.id);
  }
}

@Global()
@Module({ controllers: [WalletController], providers: [WalletService], exports: [WalletService] })
export class WalletModule {}
