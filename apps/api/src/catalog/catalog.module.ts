import {
  Controller,
  DefaultValuePipe,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { Public } from '../common/auth.decorators';
import { num } from '../common/money';

const outcomeView = (o: { id: string; code: string; odds: Prisma.Decimal; result: string }) => ({
  id: o.id,
  code: o.code,
  odds: num(o.odds),
  result: o.result,
});

type MarketWithOutcomes = Prisma.MarketGetPayload<{ include: { outcomes: true } }>;

export const marketView = (m: MarketWithOutcomes) => ({
  id: m.id,
  type: m.type,
  line: num(m.line),
  status: m.status,
  outcomes: [...m.outcomes].sort((a, b) => a.sortOrder - b.sortOrder).map(outcomeView),
});

/** публічний каталог: дисципліни, турніри, лінія й сторінка події (доступно гостю) */
@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /** дисципліни з турнірами й кількістю майбутніх подій (для бічного меню) */
  async sports() {
    const now = new Date();
    const sports = await this.prisma.sport.findMany({
      orderBy: { sortOrder: 'asc' },
      include: {
        tournaments: {
          include: { _count: { select: { events: { where: { status: 'SCHEDULED', startsAt: { gt: now } } } } } },
          orderBy: { name: 'asc' },
        },
      },
    });
    return sports.map((s) => {
      const tournaments = s.tournaments
        .map((t) => ({ id: t.id, name: t.name, country: t.country, events: t._count.events }))
        .filter((t) => t.events > 0);
      return {
        id: s.id,
        code: s.code,
        name: s.name,
        isEsport: s.isEsport,
        events: tournaments.reduce((a, t) => a + t.events, 0),
        tournaments,
      };
    });
  }

  /**
   * лінія: майбутні події з основним ринком.
   * фільтри: дисципліна (код), турнір, дата (YYYY-MM-DD у поясі tz), пошук за командою
   */
  async events(q: {
    sport?: string;
    tournament?: string;
    date?: string;
    tz?: string;
    search?: string;
    page: number;
    pageSize: number;
  }) {
    const now = new Date();
    const where: Prisma.EventWhereInput = {
      status: 'SCHEDULED',
      startsAt: { gt: now },
      ...(q.sport ? { sport: { code: q.sport } } : {}),
      ...(q.tournament ? { tournamentId: q.tournament } : {}),
      ...(q.search
        ? {
            OR: [
              { home: { contains: q.search, mode: 'insensitive' } },
              { away: { contains: q.search, mode: 'insensitive' } },
              { tournament: { name: { contains: q.search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    if (q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date)) {
      const { from, to } = dayRange(q.date, q.tz);
      where.startsAt = { gt: now > from ? now : from, lt: to };
    }
    const [items, total] = await Promise.all([
      this.prisma.event.findMany({
        where,
        orderBy: [{ startsAt: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: {
          sport: true,
          tournament: true,
          markets: {
            where: { type: { in: ['MATCH_RESULT', 'MATCH_WINNER'] } },
            include: { outcomes: true },
          },
          _count: { select: { markets: true } },
        },
      }),
      this.prisma.event.count({ where }),
    ]);
    return {
      items: items.map((e) => ({
        id: e.id,
        sport: { code: e.sport.code, name: e.sport.name, isEsport: e.sport.isEsport },
        tournament: { id: e.tournament.id, name: e.tournament.name },
        home: e.home,
        away: e.away,
        startsAt: e.startsAt,
        bestOf: e.bestOf,
        status: e.status,
        mainMarket: e.markets[0] ? marketView(e.markets[0]) : null,
        marketsCount: e._count.markets,
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async event(id: string) {
    const e = await this.prisma.event.findUnique({
      where: { id },
      include: {
        sport: true,
        tournament: true,
        markets: { orderBy: [{ sortOrder: 'asc' }, { line: 'asc' }], include: { outcomes: true } },
      },
    });
    if (!e) throw new NotFoundException('EVENT_NOT_FOUND');
    return {
      id: e.id,
      sport: { code: e.sport.code, name: e.sport.name, isEsport: e.sport.isEsport },
      tournament: { id: e.tournament.id, name: e.tournament.name, country: e.tournament.country },
      home: e.home,
      away: e.away,
      startsAt: e.startsAt,
      bestOf: e.bestOf,
      status: e.status,
      scoreHome: e.scoreHome,
      scoreAway: e.scoreAway,
      markets: e.markets.map(marketView),
    };
  }

  /** історія коефіцієнтів виходу для графіка на сторінці події */
  async oddsHistory(outcomeId: string) {
    const h = await this.prisma.oddsHistory.findMany({
      where: { outcomeId },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return h.map((x) => ({ odds: num(x.odds), reason: x.reason, at: x.createdAt }));
  }
}

/** межі доби YYYY-MM-DD у заданому поясі (за замовчуванням Europe/Kyiv) */
export function dayRange(date: string, tz = 'Europe/Kyiv') {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
  } catch {
    tz = 'Europe/Kyiv';
  }
  const utcMidnight = new Date(`${date}T00:00:00Z`);
  // зсув часового поясу на цю дату
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(utcMidnight);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  const offset = local - utcMidnight.getTime();
  const from = new Date(utcMidnight.getTime() - offset);
  return { from, to: new Date(from.getTime() + 86400_000) };
}

@ApiTags('Лінія подій')
@Public()
@Controller()
export class CatalogController {
  constructor(private readonly svc: CatalogService) {}

  @Get('sports')
  sports() {
    return this.svc.sports();
  }

  @Get('events')
  events(
    @Query('sport') sport?: string,
    @Query('tournament') tournament?: string,
    @Query('date') date?: string,
    @Query('tz') tz?: string,
    @Query('q') search?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
    @Query('pageSize', new DefaultValuePipe(50), ParseIntPipe) pageSize = 50,
  ) {
    return this.svc.events({
      sport, tournament, date, tz, search: search?.trim() || undefined,
      page: Math.max(1, page),
      pageSize: Math.min(100, Math.max(1, pageSize)),
    });
  }

  @Get('events/:id')
  event(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.event(id);
  }

  @Get('outcomes/:id/history')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.oddsHistory(id);
  }
}

@Module({ controllers: [CatalogController], providers: [CatalogService], exports: [CatalogService] })
export class CatalogModule {}
