import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EventStatus, Prisma, Role, UserStatus } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { AuditService } from '../common/audit.service';
import { SettingsService, PlatformSettings } from '../common/settings.service';
import { PricingService } from '../pricing/pricing.service';
import { MarketsBuilder } from '../pricing/markets.builder';
import { SettlementService } from '../settlement/settlement.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { D, num } from '../common/money';
import { ProviderMarket } from '../integrations/provider.types';
import { betView } from '../bets/bets.service';
import { CreateEventDto, UpdateEventDto, UpdateMarketDto } from './admin.dto';

const DAY = 86400_000;

/**
 * події, що чекають підтвердження результату: почались (або вже завершились за API),
 * але ставки ще не розраховані
 */
const awaitingResult = (): Prisma.EventWhereInput => ({
  OR: [{ status: { in: ['STARTED', 'FINISHED'] } }, { status: 'SCHEDULED', startsAt: { lte: new Date() } }],
});

/**
 * логіка адмінки: статистика, події, ринки, маржа, налаштування, користувачі.
 * кожна зміна потрапляє в журнал аудиту
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly pricing: PricingService,
    private readonly builder: MarketsBuilder,
    private readonly settlement: SettlementService,
    private readonly rt: RealtimeGateway,
  ) {}

  // статистика

  /**
   * зведення для огляду: користувачі, активні сесії, ставки й GGR за добу,
   * нерозраховані ставки, події за статусами і графік ставок за 7 днів
   */
  async stats() {
    const since = new Date(Date.now() - DAY);
    const [users, newUsers, betsDay, pending, settledDay, events, finished, tickets, activeSessions] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.user.count({ where: { createdAt: { gte: since } } }),
      this.prisma.bet.aggregate({ where: { createdAt: { gte: since } }, _count: true, _sum: { stake: true } }),
      this.prisma.bet.aggregate({ where: { status: 'PENDING' }, _count: true, _sum: { stake: true, potentialWin: true } }),
      this.prisma.bet.aggregate({
        where: { settledAt: { gte: since } },
        _sum: { stake: true, payout: true },
      }),
      this.prisma.event.groupBy({ by: ['status'], _count: true }),
      this.prisma.event.count({ where: awaitingResult() }),
      this.prisma.supportTicket.count({ where: { status: 'OPEN' } }),
      this.prisma.session.count({ where: { revokedAt: null, lastUsedAt: { gte: new Date(Date.now() - 3600_000) } } }),
    ]);
    // GGR за добу = розраховані ставки − виплати
    const ggr = D(settledDay._sum.stake ?? 0).minus(settledDay._sum.payout ?? 0);

    const last7 = await this.prisma.$queryRaw<{ day: Date; bets: bigint; stake: Prisma.Decimal }[]>`
      SELECT date_trunc('day', "createdAt") AS day, count(*) AS bets, COALESCE(sum(stake), 0) AS stake
      FROM "Bet" WHERE "createdAt" >= now() - interval '7 days'
      GROUP BY 1 ORDER BY 1`;
    return {
      users,
      newUsers,
      activeSessions,
      betsDay: betsDay._count,
      stakeDay: num(betsDay._sum.stake) ?? 0,
      pendingBets: pending._count,
      pendingStake: num(pending._sum.stake) ?? 0,
      pendingPotential: num(pending._sum.potentialWin) ?? 0,
      ggrDay: num(ggr),
      events: Object.fromEntries(events.map((e) => [e.status, e._count])),
      resultsToConfirm: finished,
      openTickets: tickets,
      last7: last7.map((r) => ({ day: r.day, bets: Number(r.bets), stake: num(r.stake) })),
    };
  }

  // події

  /** список подій; status = AWAITING дає чергу підтвердження результатів */
  async events(f: { status?: EventStatus | 'AWAITING'; sport?: string; q?: string; page: number }) {
    // умови через AND, бо і черга, і пошук уже використовують OR
    const where: Prisma.EventWhereInput = {
      AND: [
        f.status === 'AWAITING' ? awaitingResult() : f.status ? { status: f.status } : {},
        f.sport ? { sport: { code: f.sport } } : {},
        f.q
          ? { OR: [{ home: { contains: f.q, mode: 'insensitive' } }, { away: { contains: f.q, mode: 'insensitive' } }] }
          : {},
      ],
    };
    const pageSize = 30;
    // спершу найближчі заплановані, а для завершених найсвіжіші
    const order: Prisma.SortOrder = f.status && !['SCHEDULED', 'AWAITING'].includes(f.status) ? 'desc' : 'asc';
    const [items, total] = await Promise.all([
      this.prisma.event.findMany({
        where,
        orderBy: { startsAt: order },
        skip: (f.page - 1) * pageSize,
        take: pageSize,
        include: {
          sport: true,
          tournament: true,
          markets: { select: { outcomes: { select: { stakeVolume: true } } } },
        },
      }),
      this.prisma.event.count({ where }),
    ]);
    return {
      items: items.map((e) => ({
        id: e.id,
        sport: e.sport.code,
        tournament: e.tournament.name,
        home: e.home,
        away: e.away,
        startsAt: e.startsAt,
        status: e.status,
        source: e.source,
        bestOf: e.bestOf,
        score: e.scoreHome != null ? `${e.scoreHome}:${e.scoreAway}` : null,
        apiScore: e.apiScoreHome != null ? `${e.apiScoreHome}:${e.apiScoreAway}` : null,
        volume: num(e.markets.flatMap((m) => m.outcomes).reduce((a, o) => a.plus(o.stakeVolume), D(0))),
      })),
      total,
      page: f.page,
      pageSize,
    };
  }

  /** деталі події для трейдингу: ринки, маржа, обсяг і макс. виплата на кожен вихід */
  async event(id: string) {
    const e = await this.prisma.event.findUnique({
      where: { id },
      include: {
        sport: true,
        tournament: true,
        markets: {
          orderBy: [{ sortOrder: 'asc' }, { line: 'asc' }],
          include: { outcomes: { orderBy: { sortOrder: 'asc' } } },
        },
      },
    });
    if (!e) throw new NotFoundException('EVENT_NOT_FOUND');
    const s = await this.settings.get();
    const outcomeIds = e.markets.flatMap((m) => m.outcomes.map((o) => o.id));
    // макс. виплата: сума можливих виграшів нерозрахованих ставок з цим виходом
    const exposure = await this.prisma.$queryRaw<{ outcomeId: string; payout: Prisma.Decimal; bets: bigint }[]>`
      SELECT s."outcomeId", COALESCE(sum(b."potentialWin"), 0) AS payout, count(*) AS bets
      FROM "BetSelection" s JOIN "Bet" b ON b.id = s."betId"
      WHERE s."outcomeId" = ANY(${outcomeIds}::text[]) AND b.status = 'PENDING'
      GROUP BY s."outcomeId"`;
    const exp = new Map(exposure.map((x) => [x.outcomeId, x]));
    return {
      id: e.id,
      sport: { id: e.sport.id, code: e.sport.code, name: e.sport.name, margin: num(e.sport.margin) },
      tournament: { id: e.tournament.id, name: e.tournament.name, margin: num(e.tournament.margin) },
      home: e.home,
      away: e.away,
      startsAt: e.startsAt,
      status: e.status,
      source: e.source,
      bestOf: e.bestOf,
      scoreHome: e.scoreHome,
      scoreAway: e.scoreAway,
      apiScoreHome: e.apiScoreHome,
      apiScoreAway: e.apiScoreAway,
      globalMargin: s.margin,
      markets: e.markets.map((m) => ({
        id: m.id,
        type: m.type,
        line: num(m.line),
        status: m.status,
        margin: num(m.margin),
        effectiveMargin: Number(m.margin ?? e.tournament.margin ?? e.sport.margin ?? s.margin),
        autoPricing: m.autoPricing,
        outcomes: m.outcomes.map((o) => ({
          id: o.id,
          code: o.code,
          odds: num(o.odds),
          baseProb: Number(o.baseProb),
          volume: num(o.stakeVolume),
          result: o.result,
          maxPayout: num(exp.get(o.id)?.payout ?? null) ?? 0,
          bets: Number(exp.get(o.id)?.bets ?? 0),
        })),
      })),
    };
  }

  /**
   * створює подію вручну разом із ринками, коефіцієнти рахуються з базових ймовірностей і маржі
   * @param adminId хто створив (для аудиту)
   * @throws NotFoundException якщо дисципліни нема
   */
  async createEvent(adminId: string, dto: CreateEventDto) {
    const sport = await this.prisma.sport.findUnique({ where: { id: dto.sportId } });
    if (!sport) throw new BadRequestException('SPORT_NOT_FOUND');
    const startsAt = new Date(dto.startsAt);
    if (startsAt <= new Date()) throw new BadRequestException('START_IN_PAST');
    if (!sport.isEsport && !dto.drawOdds) throw new BadRequestException('DRAW_ODDS_REQUIRED');

    const markets: ProviderMarket[] = sport.isEsport
      ? [{ type: 'MATCH_WINNER', odds: { HOME: dto.homeOdds, AWAY: dto.awayOdds } }]
      : [{ type: 'MATCH_RESULT', odds: { HOME: dto.homeOdds, DRAW: dto.drawOdds!, AWAY: dto.awayOdds } }];
    if (dto.total) {
      markets.push({ type: 'TOTAL', line: dto.total.line, odds: { OVER: dto.total.over, UNDER: dto.total.under } });
    }

    const id = await this.prisma.$transaction(async (tx) => {
      let tournament = dto.tournamentId
        ? await tx.tournament.findUnique({ where: { id: dto.tournamentId } })
        : null;
      if (!tournament) {
        if (!dto.tournamentName) throw new BadRequestException('TOURNAMENT_REQUIRED');
        tournament = await tx.tournament.create({
          data: { sportId: sport.id, name: dto.tournamentName, provider: 'manual' },
        });
      }
      const ev = await tx.event.create({
        data: {
          sportId: sport.id,
          tournamentId: tournament.id,
          home: dto.home,
          away: dto.away,
          startsAt,
          bestOf: sport.isEsport ? (dto.bestOf ?? 3) : null,
          source: 'MANUAL',
        },
      });
      await this.builder.create(tx, ev.id, markets, tournament.margin ?? sport.margin);
      await this.audit.log(adminId, 'EVENT_CREATE', 'Event', ev.id, { ...dto }, tx);
      return ev.id;
    });
    return this.event(id);
  }

  /**
   * змінює заплановану подію: команди й час початку (тільки в майбутньому)
   * @throws NotFoundException якщо події нема
   * @throws BadRequestException EVENT_NOT_EDITABLE / START_IN_PAST
   */
  async updateEvent(adminId: string, id: string, dto: UpdateEventDto) {
    const e = await this.prisma.event.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('EVENT_NOT_FOUND');
    if (e.status !== 'SCHEDULED') throw new BadRequestException('EVENT_NOT_EDITABLE');
    const data: Prisma.EventUpdateInput = {};
    if (dto.home) data.home = dto.home;
    if (dto.away) data.away = dto.away;
    if (dto.startsAt) {
      const d = new Date(dto.startsAt);
      if (d <= new Date()) throw new BadRequestException('START_IN_PAST');
      data.startsAt = d;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.event.update({ where: { id }, data });
      await this.audit.log(adminId, 'EVENT_UPDATE', 'Event', id, { ...dto }, tx);
    });
    return this.event(id);
  }

  /**
   * змінює стан ринку: пауза/відкриття, автоціноутворення
   * @throws NotFoundException якщо ринку нема
   */
  async updateMarket(adminId: string, id: string, dto: UpdateMarketDto) {
    const m = await this.prisma.market.findUnique({ where: { id }, include: { event: true } });
    if (!m) throw new NotFoundException('MARKET_NOT_FOUND');
    if (!['OPEN', 'SUSPENDED'].includes(m.status)) throw new BadRequestException('MARKET_CLOSED');
    await this.prisma.$transaction(async (tx) => {
      await tx.market.update({
        where: { id },
        data: {
          ...(dto.status ? { status: dto.status } : {}),
          ...(dto.margin !== undefined ? { margin: dto.margin } : {}),
          ...(dto.autoPricing !== undefined ? { autoPricing: dto.autoPricing } : {}),
        },
      });
      await this.audit.log(adminId, 'MARKET_UPDATE', 'Market', id, { ...dto }, tx);
    });
    if (dto.margin !== undefined || dto.autoPricing) await this.pricing.recalcMarket(id, 'MANUAL');
    if (dto.status) this.rt.broadcast('market', { eventId: m.eventId, marketId: id, status: dto.status });
    return this.event(m.eventId);
  }

  /** пауза / відновлення прийому ставок на всіх ринках події */
  async suspendEvent(adminId: string, eventId: string, suspend: boolean) {
    const status = suspend ? 'SUSPENDED' : 'OPEN';
    await this.prisma.$transaction(async (tx) => {
      await tx.market.updateMany({
        where: { eventId, status: { in: ['OPEN', 'SUSPENDED'] } },
        data: { status },
      });
      await this.audit.log(adminId, suspend ? 'EVENT_SUSPEND' : 'EVENT_RESUME', 'Event', eventId, {}, tx);
    });
    this.rt.broadcast('market', { eventId, status });
    return this.event(eventId);
  }

  /**
   * ручні коефіцієнти для відкритого чи призупиненого ринку, зміни летять клієнтам
   * @param odds коефіцієнти за кодами виходів, кожен від 1.01 до 1000
   * @throws BadRequestException ODDS_INVALID / MARKET_CLOSED
   */
  async setOdds(adminId: string, marketId: string, odds: Record<string, number>) {
    for (const v of Object.values(odds)) {
      if (typeof v !== 'number' || !(v >= 1.01) || v > 1000) throw new BadRequestException('ODDS_INVALID');
    }
    const m = await this.prisma.market.findUnique({ where: { id: marketId } });
    if (!m) throw new NotFoundException('MARKET_NOT_FOUND');
    if (!['OPEN', 'SUSPENDED'].includes(m.status)) throw new BadRequestException('MARKET_CLOSED');
    const updates = await this.prisma.$transaction(async (tx) => {
      const u = await this.pricing.setManualOdds(marketId, odds, tx);
      await this.audit.log(adminId, 'ODDS_SET', 'Market', marketId, { odds }, tx);
      return u;
    });
    this.pricing.publish(updates);
    return this.event(m.eventId);
  }

  /** підтверджує результат і розраховує всі ставки (через SettlementService) */
  confirmResult(adminId: string, eventId: string, scoreHome: number, scoreAway: number) {
    return this.settlement.confirmResult(eventId, scoreHome, scoreAway, adminId);
  }

  /** скасовує подію й повертає ставки (через SettlementService) */
  cancelEvent(adminId: string, eventId: string) {
    return this.settlement.cancelEvent(eventId, adminId);
  }

  // маржа і налаштування

  /** дисципліни й турніри з поточною та ефективною маржею (своя або платформи) */
  async sports() {
    const s = await this.settings.get();
    const sports = await this.prisma.sport.findMany({
      orderBy: { sortOrder: 'asc' },
      include: { tournaments: { orderBy: { name: 'asc' } } },
    });
    return {
      globalMargin: s.margin,
      sports: sports.map((sp) => ({
        id: sp.id,
        code: sp.code,
        name: sp.name,
        isEsport: sp.isEsport,
        margin: num(sp.margin),
        tournaments: sp.tournaments.map((t) => ({ id: t.id, name: t.name, margin: num(t.margin) })),
      })),
    };
  }

  /** маржа дисципліни; `null` означає брати маржу платформи */
  async setSportMargin(adminId: string, id: string, margin: number | null) {
    await this.prisma.sport.update({ where: { id }, data: { margin } });
    await this.audit.log(adminId, 'MARGIN_SPORT', 'Sport', id, { margin });
    await this.pricing.recalcMany({ event: { sportId: id } });
    return this.sports();
  }

  /** маржа турніру; `null` означає брати маржу дисципліни */
  async setTournamentMargin(adminId: string, id: string, margin: number | null) {
    await this.prisma.tournament.update({ where: { id }, data: { margin } });
    await this.audit.log(adminId, 'MARGIN_TOURNAMENT', 'Tournament', id, { margin });
    await this.pricing.recalcMany({ event: { tournamentId: id } });
    return this.sports();
  }

  /** оновлює налаштування й пише в аудит значення «до» і «після» */
  async updateSettings(adminId: string, patch: Partial<PlatformSettings>) {
    const before = await this.settings.get();
    const after = await this.settings.update(patch);
    await this.audit.log(adminId, 'SETTINGS_UPDATE', 'Setting', null, { ...patch });
    const pricingChanged = (['margin', 'pricingAlpha', 'pricingMaxShift', 'pricingVolumeThreshold'] as const).some(
      (k) => patch[k] !== undefined && patch[k] !== before[k],
    );
    if (pricingChanged) await this.pricing.recalcMany({});
    return after;
  }

  // користувачі

  /** користувачі з пошуком за email/нікнеймом і фільтрами за статусом і роллю, по 30 на сторінку */
  async users(f: { q?: string; status?: UserStatus; role?: Role; page: number }) {
    const where: Prisma.UserWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.role ? { role: f.role } : {}),
      ...(f.q
        ? {
            OR: [
              { email: { contains: f.q, mode: 'insensitive' } },
              { nickname: { contains: f.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const pageSize = 30;
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (f.page - 1) * pageSize,
        take: pageSize,
        include: { wallet: true, _count: { select: { bets: true } } },
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      items: items.map((u) => ({
        id: u.id,
        email: u.email,
        nickname: u.nickname,
        role: u.role,
        status: u.status,
        emailVerified: u.emailVerified,
        balance: num(u.wallet?.balance) ?? 0,
        bets: u._count.bets,
        createdAt: u.createdAt,
      })),
      total,
      page: f.page,
      pageSize,
    };
  }

  /**
   * картка користувача: профіль, баланс, ліміти, останні ставки й транзакції
   * @throws NotFoundException якщо користувача нема
   */
  async user(id: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      include: { wallet: true, limits: true },
    });
    if (!u) throw new NotFoundException('USER_NOT_FOUND');
    const [bets, transactions, agg] = await Promise.all([
      this.prisma.bet.findMany({
        where: { userId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: {
          selections: {
            include: { outcome: { include: { market: { include: { event: { include: { sport: true, tournament: true } } } } } } },
          },
        },
      }),
      this.prisma.transaction.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.bet.aggregate({ where: { userId: id }, _sum: { stake: true, payout: true }, _count: true }),
    ]);
    const now = new Date();
    return {
      id: u.id,
      email: u.email,
      nickname: u.nickname,
      role: u.role,
      status: u.status,
      emailVerified: u.emailVerified,
      birthDate: u.birthDate,
      language: u.language,
      createdAt: u.createdAt,
      balance: num(u.wallet?.balance) ?? 0,
      totals: {
        bets: agg._count,
        staked: num(agg._sum.stake) ?? 0,
        paidOut: num(agg._sum.payout) ?? 0,
      },
      responsible: {
        dailyBetLimit: num(u.limits?.dailyBetLimit),
        weeklyBetLimit: num(u.limits?.weeklyBetLimit),
        monthlyDepositLimit: num(u.limits?.monthlyDepositLimit),
        timeoutUntil: u.limits?.timeoutUntil && u.limits.timeoutUntil > now ? u.limits.timeoutUntil : null,
        selfExcludedUntil:
          u.limits?.selfExcludedUntil && u.limits.selfExcludedUntil > now ? u.limits.selfExcludedUntil : null,
      },
      bets: bets.map(betView),
      transactions: transactions.map((t) => ({ ...t, amount: num(t.amount), balanceAfter: num(t.balanceAfter) })),
    };
  }

  /** блокування завершує всі сесії і рве WebSocket-з'єднання користувача */
  async setUserStatus(adminId: string, id: string, status: UserStatus) {
    if (id === adminId) throw new BadRequestException('CANNOT_CHANGE_SELF');
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { status } });
      if (status === 'BLOCKED') {
        await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await this.audit.log(adminId, status === 'BLOCKED' ? 'USER_BLOCK' : 'USER_UNBLOCK', 'User', id, {}, tx);
    });
    if (status === 'BLOCKED') this.rt.disconnectUser(id);
    return this.user(id);
  }

  /**
   * змінює роль користувача, свою власну змінити не можна
   * @throws BadRequestException CANNOT_CHANGE_SELF
   */
  async setUserRole(adminId: string, id: string, role: Role) {
    if (id === adminId) throw new BadRequestException('CANNOT_CHANGE_SELF');
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { role } });
      await this.audit.log(adminId, 'USER_ROLE', 'User', id, { role }, tx);
    });
    return this.user(id);
  }

  // журнал аудиту

  /** журнал аудиту від нових до старих, по 50 на сторінку */
  async auditLog(page: number) {
    const pageSize = 50;
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { admin: { select: { nickname: true } } },
      }),
      this.prisma.auditLog.count(),
    ]);
    return { items, total, page, pageSize };
  }
}
