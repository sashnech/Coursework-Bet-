import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, ResponsibleLimits } from '@prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { D, num } from '../common/money';
import { NotificationsService } from '../notifications/notifications.service';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type LimitKey = 'dailyBetLimit' | 'weeklyBetLimit' | 'monthlyDepositLimit';
const PENDING: Record<LimitKey, { value: keyof ResponsibleLimits; remove: keyof ResponsibleLimits }> = {
  dailyBetLimit: { value: 'pendingDailyBetLimit', remove: 'pendingDailyRemove' },
  weeklyBetLimit: { value: 'pendingWeeklyBetLimit', remove: 'pendingWeeklyRemove' },
  monthlyDepositLimit: { value: 'pendingMonthlyDepositLimit', remove: 'pendingMonthlyRemove' },
};

export interface LimitsInput {
  dailyBetLimit?: number | null;
  weeklyBetLimit?: number | null;
  monthlyDepositLimit?: number | null;
  sessionReminderMinutes?: number | null;
}

/**
 * інструменти відповідальної гри:
 *  - добовий і тижневий ліміти ставок, місячний ліміт поповнення (ковзні вікна 24 год / 7 / 30 днів)
 *  - зменшення ліміту діє одразу, а збільшення чи зняття лише через 24 год
 *  - тайм-аут на 1, 6 або 12 год і самовиключення, достроково не скасовуються
 *    (ні гравцем, ні адміном)
 *  - нагадування про тривалість сесії (інтервал тут, показує клієнт)
 */
@Injectable()
export class ResponsibleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /** повертає ліміти, перед тим застосувавши відкладені зміни, яким настав час */
  async get(userId: string, tx: Tx = this.prisma): Promise<ResponsibleLimits> {
    let l = await tx.responsibleLimits.upsert({
      where: { userId },
      create: { userId },
      update: {},
    });
    if (l.pendingEffectiveAt && l.pendingEffectiveAt <= new Date()) {
      const data: Prisma.ResponsibleLimitsUpdateInput = {
        pendingEffectiveAt: null,
        pendingDailyBetLimit: null,
        pendingWeeklyBetLimit: null,
        pendingMonthlyDepositLimit: null,
        pendingDailyRemove: false,
        pendingWeeklyRemove: false,
        pendingMonthlyRemove: false,
      };
      for (const key of Object.keys(PENDING) as LimitKey[]) {
        const p = PENDING[key];
        if (l[p.remove]) (data as Record<string, unknown>)[key] = null;
        else if (l[p.value] != null) (data as Record<string, unknown>)[key] = l[p.value];
      }
      l = await tx.responsibleLimits.update({ where: { userId }, data });
    }
    return l;
  }

  /** поточні ліміти, використання за добу/тиждень/місяць, відкладені зміни, тайм-аут і самовиключення */
  async view(userId: string) {
    const l = await this.get(userId);
    const now = Date.now();
    const [day, week, month] = await Promise.all([
      this.betSum(this.prisma, userId, new Date(now - DAY)),
      this.betSum(this.prisma, userId, new Date(now - 7 * DAY)),
      this.depositSum(userId, new Date(now - 30 * DAY)),
    ]);
    return {
      dailyBetLimit: num(l.dailyBetLimit),
      weeklyBetLimit: num(l.weeklyBetLimit),
      monthlyDepositLimit: num(l.monthlyDepositLimit),
      pending: l.pendingEffectiveAt
        ? {
            effectiveAt: l.pendingEffectiveAt,
            dailyBetLimit: l.pendingDailyRemove ? null : num(l.pendingDailyBetLimit),
            weeklyBetLimit: l.pendingWeeklyRemove ? null : num(l.pendingWeeklyBetLimit),
            monthlyDepositLimit: l.pendingMonthlyRemove ? null : num(l.pendingMonthlyDepositLimit),
            removes: {
              dailyBetLimit: l.pendingDailyRemove,
              weeklyBetLimit: l.pendingWeeklyRemove,
              monthlyDepositLimit: l.pendingMonthlyRemove,
            },
          }
        : null,
      used: { day: num(day), week: num(week), month: num(month) },
      timeoutUntil: l.timeoutUntil && l.timeoutUntil > new Date() ? l.timeoutUntil : null,
      selfExcludedUntil:
        l.selfExcludedUntil && l.selfExcludedUntil > new Date() ? l.selfExcludedUntil : null,
      sessionReminderMinutes: l.sessionReminderMinutes,
    };
  }

  /** оновлення лімітів: null знімає ліміт, undefined не змінює */
  async update(userId: string, input: LimitsInput) {
    const l = await this.get(userId);
    const now: Prisma.ResponsibleLimitsUpdateInput = {};
    const later: Prisma.ResponsibleLimitsUpdateInput = {};
    let hasLater = false;

    for (const key of Object.keys(PENDING) as LimitKey[]) {
      const v = input[key];
      if (v === undefined) continue;
      if (v !== null && (!Number.isFinite(v) || v <= 0)) {
        throw new BadRequestException('LIMIT_INVALID');
      }
      const current = l[key];
      const p = PENDING[key];
      // зменшення або новий ліміт там, де його не було, діють одразу
      const isDecrease = v !== null && (current == null || D(v).lessThan(current));
      if (isDecrease) {
        (now as Record<string, unknown>)[key] = v;
        // одночасно скасовуємо відкладене збільшення цього ліміту
        (now as Record<string, unknown>)[p.value] = null;
        (now as Record<string, unknown>)[p.remove] = false;
      } else if (v === null ? current != null : !D(v).equals(current!)) {
        // збільшення чи зняття через 24 год
        if (v === null) (later as Record<string, unknown>)[p.remove] = true;
        else {
          (later as Record<string, unknown>)[p.value] = v;
          (later as Record<string, unknown>)[p.remove] = false;
        }
        hasLater = true;
      }
    }
    if (input.sessionReminderMinutes !== undefined) {
      const m = input.sessionReminderMinutes;
      if (m !== null && (!Number.isInteger(m) || m < 5 || m > 600)) {
        throw new BadRequestException('REMINDER_INVALID');
      }
      now.sessionReminderMinutes = m;
    }
    if (hasLater) later.pendingEffectiveAt = new Date(Date.now() + DAY);

    await this.prisma.responsibleLimits.update({ where: { userId }, data: { ...now, ...later } });
    await this.notifications.notify(userId, 'LIMITS', { delayed: hasLater });
    return this.view(userId);
  }

  /**
   * тайм-аут на 1, 6 або 12 год: ставки й поповнення недоступні
   * @throws BadRequestException TIMEOUT_INVALID
   */
  async timeout(userId: string, hours: number) {
    if (![1, 6, 12].includes(hours)) throw new BadRequestException('TIMEOUT_INVALID');
    const l = await this.get(userId);
    const until = new Date(Date.now() + hours * HOUR);
    // тайм-аут можна лише подовжити
    if (!l.timeoutUntil || l.timeoutUntil < until) {
      await this.prisma.responsibleLimits.update({ where: { userId }, data: { timeoutUntil: until } });
    }
    return this.view(userId);
  }

  /**
   * самовиключення на 30, 90, 180 або 365 днів, достроково не скасовується
   * @throws BadRequestException EXCLUSION_INVALID
   */
  async selfExclude(userId: string, days: number) {
    if (![30, 90, 180, 365].includes(days)) throw new BadRequestException('EXCLUSION_INVALID');
    const l = await this.get(userId);
    const until = new Date(Date.now() + days * DAY);
    if (!l.selfExcludedUntil || l.selfExcludedUntil < until) {
      await this.prisma.responsibleLimits.update({
        where: { userId },
        data: { selfExcludedUntil: until },
      });
    }
    return this.view(userId);
  }

  /** тайм-аут і самовиключення забороняють ставки й поповнення */
  assertNotBlocked(l: ResponsibleLimits) {
    const now = new Date();
    if (l.selfExcludedUntil && l.selfExcludedUntil > now) {
      throw new ForbiddenException('SELF_EXCLUDED');
    }
    if (l.timeoutUntil && l.timeoutUntil > now) throw new ForbiddenException('TIMEOUT_ACTIVE');
  }

  /** перевірка перед ставкою (викликається всередині транзакції ставки) */
  async assertCanBet(tx: Tx, userId: string, stake: Prisma.Decimal) {
    const l = await this.get(userId, tx);
    this.assertNotBlocked(l);
    const now = Date.now();
    if (l.dailyBetLimit) {
      const used = await this.betSum(tx, userId, new Date(now - DAY));
      if (used.plus(stake).greaterThan(l.dailyBetLimit)) {
        throw new BadRequestException('DAILY_LIMIT_EXCEEDED');
      }
    }
    if (l.weeklyBetLimit) {
      const used = await this.betSum(tx, userId, new Date(now - 7 * DAY));
      if (used.plus(stake).greaterThan(l.weeklyBetLimit)) {
        throw new BadRequestException('WEEKLY_LIMIT_EXCEEDED');
      }
    }
  }

  /**
   * чи можна поповнити: нема блоку і не перевищено місячний ліміт
   * @throws BadRequestException DEPOSIT_LIMIT_EXCEEDED
   */
  async assertCanDeposit(userId: string, amount: number) {
    const l = await this.get(userId);
    this.assertNotBlocked(l);
    if (l.monthlyDepositLimit) {
      const used = await this.depositSum(userId, new Date(Date.now() - 30 * DAY));
      if (used.plus(amount).greaterThan(l.monthlyDepositLimit)) {
        throw new BadRequestException('DEPOSIT_LIMIT_EXCEEDED');
      }
    }
  }

  private async betSum(tx: Tx, userId: string, since: Date) {
    const r = await tx.bet.aggregate({
      where: { userId, createdAt: { gte: since } },
      _sum: { stake: true },
    });
    return D(r._sum.stake ?? 0);
  }

  private async depositSum(userId: string, since: Date) {
    const r = await this.prisma.payment.aggregate({
      where: { userId, status: 'SUCCEEDED', createdAt: { gte: since } },
      _sum: { amount: true },
    });
    return D(r._sum.amount ?? 0);
  }
}
