import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsNumber, IsString, Matches, Max, Min } from 'class-validator';
import { PrismaService } from '../common/prisma.service';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser, Public } from '../common/auth.decorators';
import { WalletService } from '../wallet/wallet.service';
import { ResponsibleService } from '../responsible/responsible.service';
import { NotificationsService } from '../notifications/notifications.service';
import { money, num } from '../common/money';

/**
 * поповнення VC через вбудовану тестову оплату.
 * VC не можна обміняти чи вивести, поповнення лише імітує оплату:
 * гравець створює платіж, вводить тестову картку на сторінці оплати, і сервер зараховує VC.
 * зовнішніх платіжних сервісів нема
 */

/** тестові картки: успішна і відхилена */
export const MOCK_CARDS = { success: '4242424242424242', declined: '4000000000000002' };

class DepositDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(10) @Max(100000)
  amount: number;
}

class MockPayDto {
  @Matches(/^\d{16}$/, { message: 'CARD_INVALID' }) cardNumber: string;
  @Matches(/^(0[1-9]|1[0-2])\/\d{2}$/, { message: 'EXPIRY_INVALID' }) expiry: string;
  @Matches(/^\d{3}$/, { message: 'CVC_INVALID' }) cvc: string;
  @IsString() holder: string;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly wallet: WalletService,
    private readonly responsible: ResponsibleService,
    private readonly notifications: NotificationsService,
  ) {}

  async createDeposit(userId: string, amount: number) {
    await this.responsible.assertCanDeposit(userId, amount);
    const payment = await this.prisma.payment.create({
      data: { userId, amount: money(amount), provider: 'mock' },
    });
    const web = this.config.get('WEB_URL', 'http://localhost:5173');
    return { paymentId: payment.id, redirectUrl: `${web}/wallet/checkout/${payment.id}` };
  }

  async get(userId: string, id: string) {
    const p = await this.prisma.payment.findFirst({ where: { id, userId } });
    if (!p) throw new NotFoundException('PAYMENT_NOT_FOUND');
    return { id: p.id, amount: num(p.amount), status: p.status, provider: p.provider, createdAt: p.createdAt };
  }

  /** оплата тестовою карткою */
  async mockPay(userId: string, id: string, dto: MockPayDto) {
    const p = await this.prisma.payment.findFirst({ where: { id, userId } });
    if (!p) throw new NotFoundException('PAYMENT_NOT_FOUND');
    if (p.status !== 'PENDING') throw new BadRequestException('PAYMENT_ALREADY_PROCESSED');
    if (dto.cardNumber === MOCK_CARDS.declined) {
      await this.prisma.payment.update({ where: { id }, data: { status: 'FAILED' } });
      throw new BadRequestException('CARD_DECLINED');
    }
    if (dto.cardNumber !== MOCK_CARDS.success) throw new BadRequestException('CARD_NOT_TEST');
    return this.complete(id);
  }

  /** зарахування успішного платежу, ідемпотентно (повторний виклик нічого не змінить) */
  async complete(paymentId: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const p = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!p || p.status !== 'PENDING') return null;
      await tx.payment.update({ where: { id: p.id }, data: { status: 'SUCCEEDED' } });
      const balance = await this.wallet.apply(tx, p.userId, p.amount, 'DEPOSIT', { paymentId: p.id });
      return { userId: p.userId, amount: num(p.amount), balance: num(balance) };
    });
    if (result) {
      await this.wallet.pushBalance(result.userId);
      await this.notifications.notify(result.userId, 'DEPOSIT', { amount: result.amount });
    }
    return { ok: true, balance: result?.balance };
  }
}

@ApiTags('Оплата')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly svc: PaymentsService) {}

  /** тестові картки для сторінки оплати */
  @Public() @Get('config')
  config() {
    return { testCards: MOCK_CARDS };
  }

  @ApiBearerAuth() @Post('deposit')
  deposit(@CurrentUser() u: AuthUser, @Body() dto: DepositDto) {
    return this.svc.createDeposit(u.id, dto.amount);
  }

  @ApiBearerAuth() @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(u.id, id);
  }

  @ApiBearerAuth() @Post(':id/mock-pay') @HttpCode(200)
  mockPay(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MockPayDto) {
    return this.svc.mockPay(u.id, id, dto);
  }
}

@Module({ controllers: [PaymentsController], providers: [PaymentsService] })
export class PaymentsModule {}
