import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BetStatus, BetType, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { SettingsService } from '../common/settings.service';
import { D, money, num } from '../common/money';
import { WalletService } from '../wallet/wallet.service';
import { ResponsibleService } from '../responsible/responsible.service';
import { BET_PLACED, BetPlacedEvent } from '../pricing/pricing.service';

export interface PlaceBetInput {
  type: BetType;
  stake: number;
  /** вибрані виходи й коефіцієнти, які бачив гравець */
  selections: { outcomeId: string; odds: number }[];
  /** погодитись на нові коефіцієнти, якщо вони змінились */
  acceptOddsChanges?: boolean;
}

const betInclude = {
  selections: {
    include: {
      outcome: {
        include: {
          market: {
            include: { event: { include: { sport: true, tournament: true } } },
          },
        },
      },
    },
  },
} satisfies Prisma.BetInclude;

type BetFull = Prisma.BetGetPayload<{ include: typeof betInclude }>;

export const betView = (b: BetFull) => ({
  id: b.id,
  type: b.type,
  stake: num(b.stake),
  totalOdds: num(b.totalOdds),
  potentialWin: num(b.potentialWin),
  status: b.status,
  payout: num(b.payout),
  createdAt: b.createdAt,
  settledAt: b.settledAt,
  selections: b.selections.map((s) => ({
    id: s.id,
    outcomeId: s.outcomeId,
    code: s.outcome.code,
    odds: num(s.odds),
    result: s.result,
    market: { id: s.outcome.market.id, type: s.outcome.market.type, line: num(s.outcome.market.line) },
    event: {
      id: s.outcome.market.event.id,
      home: s.outcome.market.event.home,
      away: s.outcome.market.event.away,
      startsAt: s.outcome.market.event.startsAt,
      status: s.outcome.market.event.status,
      scoreHome: s.outcome.market.event.scoreHome,
      scoreAway: s.outcome.market.event.scoreAway,
      sport: s.outcome.market.event.sport.code,
      tournament: s.outcome.market.event.tournament.name,
    },
  })),
});

/**
 * прийом і перегляд ставок; ставка йде в одній транзакції з блокуванням гаманця,
 * щоб паралельні ставки не пробили баланс; перевіряються ліміти, ринки й зміна коефіцієнтів
 */
@Injectable()
export class BetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly wallet: WalletService,
    private readonly responsible: ResponsibleService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * розміщення ставки, перевіряємо:
   *  - тип і кількість виходів (ординар 1, експрес 2..10, з однієї події не більше одного)
   *  - подія не почалась, ринок відкритий
   *  - коефіцієнти не змінились (або гравець погодився з новими)
   *  - мінімальну суму й максимальний виграш
   *  - ліміти відповідальної гри, тайм-аут, самовиключення
   *  - чи вистачає балансу
   * списання і створення ставки йдуть в одній транзакції з блокуванням гаманця
   */
  async place(userId: string, input: PlaceBetInput) {
    const s = await this.settings.get();
    const n = input.selections.length;
    if (input.type === 'SINGLE' && n !== 1) throw new BadRequestException('SINGLE_NEEDS_ONE');
    if (input.type === 'EXPRESS' && (n < 2 || n > s.maxSelections)) {
      throw new BadRequestException('EXPRESS_SELECTIONS_COUNT');
    }
    const stake = money(input.stake);
    if (stake.lessThan(s.minStake)) throw new BadRequestException('STAKE_TOO_LOW');

    const ids = input.selections.map((x) => x.outcomeId);
    if (new Set(ids).size !== n) throw new BadRequestException('DUPLICATE_SELECTION');

    const bet = await this.prisma.$transaction(async (tx) => {
      const outcomes = await tx.outcome.findMany({
        where: { id: { in: ids } },
        include: { market: { include: { event: true } } },
      });
      if (outcomes.length !== n) throw new BadRequestException('OUTCOME_NOT_FOUND');

      const now = new Date();
      const eventIds = new Set<string>();
      const changed: { outcomeId: string; odds: number }[] = [];
      for (const sel of input.selections) {
        const o = outcomes.find((x) => x.id === sel.outcomeId)!;
        const ev = o.market.event;
        if (ev.status !== 'SCHEDULED' || ev.startsAt <= now) throw new BadRequestException('EVENT_STARTED');
        if (o.market.status !== 'OPEN') throw new BadRequestException('MARKET_SUSPENDED');
        if (eventIds.has(ev.id)) throw new BadRequestException('SAME_EVENT_IN_EXPRESS');
        eventIds.add(ev.id);
        if (Math.abs(Number(o.odds) - sel.odds) >= 0.005) {
          changed.push({ outcomeId: o.id, odds: Number(o.odds) });
        }
      }
      if (changed.length && !input.acceptOddsChanges) {
        throw new ConflictException({ message: 'ODDS_CHANGED', changed });
      }

      // фіксуємо коефіцієнти, які зараз у системі
      const totalOdds = outcomes.reduce((acc, o) => acc.times(o.odds), D(1)).toDecimalPlaces(2);
      const potentialWin = money(stake.times(totalOdds));
      if (potentialWin.greaterThan(s.maxWin)) {
        throw new BadRequestException({ message: 'MAX_WIN_EXCEEDED', maxWin: s.maxWin });
      }

      await this.responsible.assertCanBet(tx, userId, stake);
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      if (user.status !== 'ACTIVE') throw new ForbiddenException('USER_BLOCKED');

      const created = await tx.bet.create({
        data: {
          userId,
          type: input.type,
          stake,
          totalOdds,
          potentialWin,
          selections: {
            create: input.selections.map((sel) => ({
              outcomeId: sel.outcomeId,
              odds: outcomes.find((o) => o.id === sel.outcomeId)!.odds,
            })),
          },
        },
      });
      // списання; якщо грошей мало, кине INSUFFICIENT_FUNDS і транзакція відкотиться
      await this.wallet.apply(tx, userId, stake.negated(), 'BET', { betId: created.id });
      // обсяг ставок на виходах потрібен для перерахунку коефіцієнтів
      await tx.outcome.updateMany({
        where: { id: { in: ids } },
        data: { stakeVolume: { increment: stake } },
      });
      return tx.bet.findUniqueOrThrow({ where: { id: created.id }, include: betInclude });
    });

    await this.wallet.pushBalance(userId);
    const marketIds = [...new Set(bet.selections.map((x) => x.outcome.marketId))];
    this.events.emit(BET_PLACED, { marketIds } satisfies BetPlacedEvent);
    return betView(bet);
  }

  async list(
    userId: string,
    f: { status?: BetStatus; type?: BetType; from?: Date; to?: Date; page: number; pageSize: number },
  ) {
    const where: Prisma.BetWhereInput = {
      userId,
      ...(f.status ? { status: f.status } : {}),
      ...(f.type ? { type: f.type } : {}),
      ...(f.from || f.to ? { createdAt: { gte: f.from, lte: f.to } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.bet.findMany({
        where,
        include: betInclude,
        orderBy: { createdAt: 'desc' },
        skip: (f.page - 1) * f.pageSize,
        take: f.pageSize,
      }),
      this.prisma.bet.count({ where }),
    ]);
    return { items: items.map(betView), total, page: f.page, pageSize: f.pageSize };
  }

  /**
   * одна ставка поточного користувача з виходами й результатами
   * @throws NotFoundException якщо ставки нема або вона чужа
   */
  async one(userId: string, id: string) {
    const b = await this.prisma.bet.findFirst({ where: { id, userId }, include: betInclude });
    if (!b) throw new BadRequestException('BET_NOT_FOUND');
    return betView(b);
  }

  /**
   * статистика гравця за період: кількість ставок, частка виграшних, середній коефіцієнт,
   * прибуток, розподіл за дисциплінами й графік балансу
   */
  async stats(userId: string, from?: Date, to?: Date) {
    const range = from || to ? { gte: from, lte: to } : undefined;
    const bets = await this.prisma.bet.findMany({
      where: { userId, ...(range ? { createdAt: range } : {}) },
      include: { selections: { include: { outcome: { include: { market: { include: { event: { include: { sport: true } } } } } } } } },
    });
    const settled = bets.filter((b) => b.status !== 'PENDING');
    const won = settled.filter((b) => b.status === 'WON').length;
    const lost = settled.filter((b) => b.status === 'LOST').length;
    const staked = settled.reduce((a, b) => a.plus(b.stake), D(0));
    const returned = settled.reduce((a, b) => a.plus(b.payout ?? 0), D(0));
    const avgOdds = bets.length
      ? bets.reduce((a, b) => a + Number(b.totalOdds), 0) / bets.length
      : 0;

    const bySport = new Map<string, { sport: string; count: number; staked: Prisma.Decimal; profit: Prisma.Decimal }>();
    for (const b of bets) {
      // експрес з різних дисциплін позначаємо як "mixed"
      const codes = new Set(b.selections.map((s) => s.outcome.market.event.sport.code));
      const key = codes.size === 1 ? [...codes][0] : 'mixed';
      const row = bySport.get(key) ?? { sport: key, count: 0, staked: D(0), profit: D(0) };
      row.count++;
      row.staked = row.staked.plus(b.stake);
      if (b.status !== 'PENDING') row.profit = row.profit.plus(b.payout ?? 0).minus(b.stake);
      bySport.set(key, row);
    }

    const tx = await this.prisma.transaction.findMany({
      where: { userId, ...(range ? { createdAt: range } : {}) },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, balanceAfter: true },
    });
    // графік балансу: точка після кожної операції, максимум 200 (рівномірна вибірка)
    const step = Math.max(1, Math.ceil(tx.length / 200));
    const points = tx.filter((_, i) => i % step === 0 || i === tx.length - 1);

    return {
      count: bets.length,
      pending: bets.length - settled.length,
      won,
      lost,
      refunded: settled.length - won - lost,
      winRate: won + lost ? Math.round((won / (won + lost)) * 1000) / 10 : 0,
      avgOdds: Math.round(avgOdds * 100) / 100,
      staked: num(staked),
      returned: num(returned),
      profit: num(returned.minus(staked)),
      bySport: [...bySport.values()].map((r) => ({
        sport: r.sport,
        count: r.count,
        staked: num(r.staked),
        profit: num(r.profit),
      })),
      balanceHistory: points.map((t) => ({ date: t.createdAt, balance: Number(t.balanceAfter) })),
    };
  }
}
