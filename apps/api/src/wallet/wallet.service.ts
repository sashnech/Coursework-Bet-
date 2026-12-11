import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { D, money, num } from '../common/money';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SettingsService } from '../common/settings.service';
import { NotificationsService } from '../notifications/notifications.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * віртуальний гаманець, єдине місце, де змінюється баланс:
 * кожна зміна йде в транзакції з блокуванням рядка гаманця (SELECT ... FOR UPDATE)
 * і пишеться в журнал операцій (Transaction).
 * так баланс завжди сходиться з журналом, а паралельні запити не спишуть двічі
 */
@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rt: RealtimeGateway,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** блокує рядок гаманця до кінця транзакції й повертає баланс */
  async lock(tx: Tx, userId: string): Promise<Prisma.Decimal> {
    const rows = await tx.$queryRaw<{ balance: Prisma.Decimal }[]>`
      SELECT balance FROM "Wallet" WHERE "userId" = ${userId} FOR UPDATE`;
    if (!rows.length) throw new BadRequestException('WALLET_NOT_FOUND');
    return D(rows[0].balance);
  }

  /**
   * змінює баланс на amount (плюс зараховує, мінус списує);
   * викликати лише всередині транзакції, повертає новий баланс
   */
  async apply(
    tx: Tx,
    userId: string,
    amount: Prisma.Decimal.Value,
    type: TransactionType,
    extra: { betId?: string; paymentId?: string; comment?: string } = {},
  ): Promise<Prisma.Decimal> {
    const delta = money(amount);
    const balance = await this.lock(tx, userId);
    const next = balance.plus(delta);
    if (next.isNegative()) throw new BadRequestException('INSUFFICIENT_FUNDS');
    await tx.wallet.update({ where: { userId }, data: { balance: next } });
    await tx.transaction.create({
      data: { userId, type, amount: delta, balanceAfter: next, ...extra },
    });
    return next;
  }

  /** шле клієнту актуальний баланс через WebSocket (після транзакції) */
  async pushBalance(userId: string) {
    const w = await this.prisma.wallet.findUnique({ where: { userId } });
    if (w) this.rt.toUser(userId, 'balance', { balance: num(w.balance) });
  }

  /** стан гаманця: баланс, сума в нерозрахованих ставках, чи доступний щоденний бонус */
  async summary(userId: string) {
    const [wallet, pending] = await Promise.all([
      this.prisma.wallet.findUniqueOrThrow({ where: { userId } }),
      this.prisma.bet.aggregate({
        where: { userId, status: 'PENDING' },
        _sum: { stake: true },
        _count: true,
      }),
    ]);
    const s = await this.settings.get();
    const nextBonusAt = wallet.lastBonusAt
      ? new Date(wallet.lastBonusAt.getTime() + DAY_MS)
      : null;
    return {
      balance: num(wallet.balance),
      inPendingBets: num(pending._sum.stake) ?? 0,
      pendingBetsCount: pending._count,
      dailyBonus: s.dailyBonus,
      canClaimBonus: !nextBonusAt || nextBonusAt <= new Date(),
      nextBonusAt,
    };
  }

  /** історія транзакцій з фільтром за типом і пагінацією */
  async transactions(userId: string, type?: TransactionType, page = 1, pageSize = 20) {
    const where = { userId, ...(type ? { type } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.transaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.transaction.count({ where }),
    ]);
    return {
      items: items.map((t) => ({ ...t, amount: num(t.amount), balanceAfter: num(t.balanceAfter) })),
      total,
      page,
      pageSize,
    };
  }

  /** щоденний бонус, не частіше ніж раз на 24 год */
  async claimDailyBonus(userId: string) {
    const s = await this.settings.get();
    const balance = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, userId);
      const w = await tx.wallet.findUniqueOrThrow({ where: { userId } });
      if (w.lastBonusAt && Date.now() - w.lastBonusAt.getTime() < DAY_MS) {
        throw new BadRequestException('BONUS_ALREADY_CLAIMED');
      }
      await tx.wallet.update({ where: { userId }, data: { lastBonusAt: new Date() } });
      return this.apply(tx, userId, s.dailyBonus, 'DAILY_BONUS');
    });
    await this.pushBalance(userId);
    await this.notifications.notify(userId, 'BONUS', { amount: s.dailyBonus });
    return { balance: num(balance) };
  }
}
