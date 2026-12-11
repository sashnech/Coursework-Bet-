import { BadRequestException, Global, Injectable, Logger, Module, NotFoundException } from '@nestjs/common';
import { BetStatus, MarketType, OutcomeResult, Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { D, money, num } from '../common/money';
import { WalletService } from '../wallet/wallet.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { AuditService } from '../common/audit.service';

/**
 * результат виходу за рахунком.
 * футбол рахуємо в голах за основний час, кіберспорт у картах.
 * фора задається для господарів (line = −1,5 означає, що вони мають виграти з різницею ≥ 2)
 */
export function resolveOutcome(
  type: MarketType,
  line: number | null,
  code: string,
  home: number,
  away: number,
): OutcomeResult {
  const r = (win: boolean) => (win ? 'WIN' : 'LOSE') as OutcomeResult;
  switch (type) {
    case 'MATCH_RESULT':
      return r(code === 'HOME' ? home > away : code === 'AWAY' ? away > home : home === away);
    case 'MATCH_WINNER':
      if (home === away) return 'VOID';
      return r(code === 'HOME' ? home > away : away > home);
    case 'DOUBLE_CHANCE':
      return r(code === '1X' ? home >= away : code === 'X2' ? away >= home : home !== away);
    case 'TOTAL': {
      const total = home + away;
      if (line == null || total === line) return 'VOID'; // ціла лінія, повернення
      return r(code === 'OVER' ? total > line : total < line);
    }
    case 'HANDICAP': {
      if (line == null) return 'VOID';
      const diff = home + line - away;
      if (diff === 0) return 'VOID';
      return r(code === 'HOME' ? diff > 0 : diff < 0);
    }
  }
}

/**
 * розрахунок ставки за результатами її виходів:
 *  - ординар: WIN дає суму × коефіцієнт, LOSE дає 0, VOID повертає суму
 *  - експрес: будь-який програний вихід валить ставку, поки є невизначені, чекаємо;
 *    повернені виходи йдуть з коефіцієнтом 1, а якщо повернені всі, повертаємо суму
 */
export function evaluateBet(
  stake: Prisma.Decimal,
  selections: { odds: Prisma.Decimal; result: OutcomeResult }[],
): { status: BetStatus; payout: Prisma.Decimal } | null {
  if (selections.some((s) => s.result === 'LOSE')) return { status: 'LOST', payout: D(0) };
  if (selections.some((s) => s.result === 'PENDING')) return null;
  const won = selections.filter((s) => s.result === 'WIN');
  if (!won.length) return { status: 'REFUNDED', payout: money(stake) };
  // загальний коефіцієнт округлюємо так само, як при прийнятті ставки (2 знаки),
  // тому виплата збігається з можливим виграшем, який бачив гравець
  const odds = won.reduce((acc, s) => acc.times(s.odds), D(1)).toDecimalPlaces(2);
  return { status: 'WON', payout: money(stake.times(odds)) };
}

interface SettledInfo {
  userId: string;
  betId: string;
  status: BetStatus;
  payout: number;
}

/**
 * підтвердження результатів і розрахунок ставок.
 * усе в одній транзакції, ставки блокуються (FOR UPDATE) і рахуються
 * лише зі статусу PENDING, тож повторне підтвердження не нарахує вдруге
 */
@Injectable()
export class SettlementService {
  private readonly log = new Logger(SettlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly notifications: NotificationsService,
    private readonly rt: RealtimeGateway,
    private readonly audit: AuditService,
  ) {}

  /** підтверджує результат події (адмін або автоматично) і розраховує ставки */
  async confirmResult(eventId: string, scoreHome: number, scoreAway: number, adminId?: string) {
    const settled = await this.prisma.$transaction(
      async (tx) => {
        const ev = await this.lockEvent(tx, eventId);
        if (ev.status === 'SETTLED' || ev.status === 'CANCELLED') {
          throw new BadRequestException('RESULT_ALREADY_CONFIRMED');
        }
        if (ev.status === 'SCHEDULED' && ev.startsAt > new Date()) {
          throw new BadRequestException('EVENT_NOT_STARTED');
        }
        if (ev.bestOf && ev.sport.isEsport) {
          const need = Math.ceil(ev.bestOf / 2);
          if (Math.max(scoreHome, scoreAway) !== need || Math.min(scoreHome, scoreAway) >= need) {
            throw new BadRequestException('SCORE_INVALID');
          }
        }
        for (const m of ev.markets) {
          for (const o of m.outcomes) {
            const result = resolveOutcome(m.type, m.line == null ? null : Number(m.line), o.code, scoreHome, scoreAway);
            await tx.outcome.update({ where: { id: o.id }, data: { result } });
            await tx.betSelection.updateMany({ where: { outcomeId: o.id }, data: { result } });
          }
        }
        await tx.market.updateMany({ where: { eventId }, data: { status: 'SETTLED' } });
        await tx.event.update({
          where: { id: eventId },
          data: { status: 'SETTLED', scoreHome, scoreAway, settledAt: new Date() },
        });
        if (adminId) {
          await this.audit.log(adminId, 'RESULT_CONFIRM', 'Event', eventId, {
            scoreHome,
            scoreAway,
            apiScore: ev.apiScoreHome != null ? `${ev.apiScoreHome}:${ev.apiScoreAway}` : null,
          }, tx);
        }
        return this.settleBetsOfEvent(tx, eventId);
      },
      { timeout: 60_000 },
    );
    await this.afterSettle(eventId, settled);
    return this.summary(settled);
  }

  /** скасування події: усі виходи повертаються, ставки перераховуються */
  async cancelEvent(eventId: string, adminId?: string) {
    const settled = await this.prisma.$transaction(
      async (tx) => {
        const ev = await this.lockEvent(tx, eventId);
        if (ev.status === 'SETTLED' || ev.status === 'CANCELLED') {
          throw new BadRequestException('EVENT_ALREADY_CLOSED');
        }
        const outcomeIds = ev.markets.flatMap((m) => m.outcomes.map((o) => o.id));
        await tx.outcome.updateMany({ where: { id: { in: outcomeIds } }, data: { result: 'VOID' } });
        await tx.betSelection.updateMany({ where: { outcomeId: { in: outcomeIds } }, data: { result: 'VOID' } });
        await tx.market.updateMany({ where: { eventId }, data: { status: 'SETTLED' } });
        await tx.event.update({ where: { id: eventId }, data: { status: 'CANCELLED', settledAt: new Date() } });
        if (adminId) await this.audit.log(adminId, 'EVENT_CANCEL', 'Event', eventId, {}, tx);
        return this.settleBetsOfEvent(tx, eventId);
      },
      { timeout: 60_000 },
    );
    await this.afterSettle(eventId, settled);
    return this.summary(settled);
  }

  private async lockEvent(tx: Tx, eventId: string) {
    await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
    const ev = await tx.event.findUnique({
      where: { id: eventId },
      include: { sport: true, markets: { include: { outcomes: true } } },
    });
    if (!ev) throw new NotFoundException('EVENT_NOT_FOUND');
    return ev;
  }

  /** розраховує всі ставки з виходами події (експреси лише коли визначені всі виходи) */
  private async settleBetsOfEvent(tx: Tx, eventId: string): Promise<SettledInfo[]> {
    const ids = await tx.$queryRaw<{ id: string }[]>`
      SELECT b.id FROM "Bet" b
      WHERE b.status = 'PENDING' AND b.id IN (
        SELECT s."betId" FROM "BetSelection" s
        JOIN "Outcome" o ON o.id = s."outcomeId"
        JOIN "Market" m ON m.id = o."marketId"
        WHERE m."eventId" = ${eventId})
      ORDER BY b.id
      FOR UPDATE`;
    const out: SettledInfo[] = [];
    for (const { id } of ids) {
      const bet = await tx.bet.findUniqueOrThrow({ where: { id }, include: { selections: true } });
      if (bet.status !== 'PENDING') continue;
      const res = evaluateBet(bet.stake, bet.selections);
      if (!res) continue;
      await tx.bet.update({
        where: { id },
        data: { status: res.status, payout: res.payout, settledAt: new Date() },
      });
      if (res.payout.greaterThan(0)) {
        await this.wallet.apply(tx, bet.userId, res.payout, res.status === 'WON' ? 'WIN' : 'REFUND', { betId: id });
      }
      out.push({ userId: bet.userId, betId: id, status: res.status, payout: Number(res.payout) });
    }
    return out;
  }

  /** після коміту: баланси, сповіщення гравцям і статус події клієнтам */
  private async afterSettle(eventId: string, settled: SettledInfo[]) {
    this.rt.broadcast('market', { eventId, closed: true });
    for (const userId of new Set(settled.map((s) => s.userId))) await this.wallet.pushBalance(userId);
    for (const s of settled) {
      const type = s.status === 'WON' ? 'BET_WON' : s.status === 'LOST' ? 'BET_LOST' : 'BET_REFUNDED';
      await this.notifications.notify(s.userId, type, { betId: s.betId, amount: s.payout });
    }
    this.log.log(`Подія ${eventId}: розраховано ставок – ${settled.length}`);
  }

  private summary(settled: SettledInfo[]) {
    const by = (st: BetStatus) => settled.filter((s) => s.status === st).length;
    return {
      settled: settled.length,
      won: by('WON'),
      lost: by('LOST'),
      refunded: by('REFUNDED'),
      paidOut: num(settled.reduce((a, s) => a.plus(s.payout), D(0))),
    };
  }
}

/** модуль розрахунку ставок */
@Global()
@Module({ providers: [SettlementService], exports: [SettlementService] })
export class SettlementModule {}
