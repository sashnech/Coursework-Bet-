import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../common/prisma.service';
import { SettingsService } from '../common/settings.service';
import { MarketsBuilder } from '../pricing/markets.builder';
import { PricingService } from '../pricing/pricing.service';
import { SettlementService } from '../settlement/settlement.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import {
  FIXTURES_PROVIDERS,
  FixturesProvider,
  ODDS_PROVIDERS,
  OddsProvider,
  OddsRequestEvent,
  ProviderEvent,
  ProviderMarket,
  SportCode,
} from './provider.types';
import { computeElo, footballFromOdds, modelMarkets, Ratings } from './odds.model';
import { SyncState } from './sync-state';

/** історія матчів для рейтингів Elo: період і частота оновлення */
const HISTORY_DAYS = 120;
const RATINGS_EVERY_MIN = 24 * 60;
/** як часто ходити по коефіцієнти (кожне джерело ще й саме стежить за лімітом) */
const ODDS_EVERY_MIN = 30;

/**
 * фонова синхронізація з джерелами; щохвилини дивимось, які задачі вже пора запускати,
 * з урахуванням розкладу джерела (ProviderSchedule), щоб не вибити безкоштовні ліміти:
 *  - розклад подій (нові події одразу з ринками й стартовими коефіцієнтами)
 *  - коефіцієнти: футбол з The Odds API (решту ринків доводить модель), кіберспорт з Elo
 *  - рейтинги кіберспорту раз на добу з історії матчів PandaScore
 *  - закриття прийому ставок на старті події
 *  - результати лише для матчів, що вже мали закінчитись (чекають адміна
 *    або розраховуються одразу, якщо ввімкнено автопідтвердження)
 * час останнього запуску лежить у БД, тож рестарт не дає зайвих запитів
 */
@Injectable()
export class SyncService {
  private readonly log = new Logger(SyncService.name);
  private running = new Set<string>();
  /** рейтинги команд за дисциплінами (кеш у пам'яті, а джерело правди в БД) */
  private ratings: Partial<Record<SportCode, Ratings>> = {};
  private ready = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly builder: MarketsBuilder,
    private readonly pricing: PricingService,
    private readonly settlement: SettlementService,
    private readonly rt: RealtimeGateway,
    private readonly state: SyncState,
    @Inject(FIXTURES_PROVIDERS) private readonly fixtures: FixturesProvider[],
    @Inject(ODDS_PROVIDERS) private readonly odds: OddsProvider[],
  ) {}

  /** не даємо задачі стартувати вдруге, поки не закінчився попередній запуск */
  private async once<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
    if (this.running.has(name)) return undefined;
    this.running.add(name);
    try {
      return await fn();
    } catch (e) {
      this.log.error(`${name}: ${(e as Error).message}`, (e as Error).stack);
      return undefined;
    } finally {
      this.running.delete(name);
    }
  }

  /** перший запуск: тягнемо рейтинги з БД, далі звичайний цикл за розкладом */
  async bootstrap() {
    for (const sport of ['cs2', 'dota2'] as const) {
      this.ratings[sport] = await this.state.get<Ratings>(`ratings:${sport}`, {});
    }
    this.ready = true;
    await this.tick();
  }

  /**
   * повна синхронізація (кнопка в адмінці): усі задачі позачергово;
   * ліміти все одно дотримуються, адаптери перевіряють їх самі
   */
  async syncAll() {
    await this.syncRatings(true);
    const fixtures = await this.syncFixtures(true);
    const closed = await this.closeStarted();
    const results = await this.syncResults(true);
    const odds = (await this.syncOdds(true)) ?? 0;
    return { ...fixtures, closed, ...results, odds };
  }

  /** щохвилинний планувальник */
  @Cron(CronExpression.EVERY_MINUTE)
  async tick() {
    if (!this.ready) return;
    await this.once('tick', async () => {
      await this.closeStarted();
      await this.syncRatings();
      await this.syncFixtures();
      await this.syncResults();
      await this.syncOdds();
    });
  }

  // рейтинги

  /** перераховує рейтинги Elo за історією матчів (раз на добу або примусово) */
  async syncRatings(force = false) {
    return this.once('ratings', async () => {
      for (const p of this.fixtures) {
        if (!p.fetchHistory) continue;
        if (!force && !(await this.state.due(`ratings:${p.name}`, RATINGS_EVERY_MIN))) continue;
        await this.state.markRun(`ratings:${p.name}`);
        for (const sport of p.sports) {
          const history = await p.fetchHistory(sport, HISTORY_DAYS);
          if (!history.length) continue;
          const r = computeElo(history);
          this.ratings[sport] = r;
          await this.state.set(`ratings:${sport}`, r);
          this.log.log(`Рейтинги ${sport}: ${history.length} матчів, ${Object.keys(r).length} команд`);
        }
        // рейтинги нові, тож перераховуємо базові імовірності майбутніх подій
        await this.state.set('last:odds:model', 0);
      }
    });
  }

  // розклад

  /** тягне розклад з усіх джерел: створює нові події, оновлює перенесені й скасовані */
  async syncFixtures(force = false) {
    return (
      (await this.once('fixtures', async () => {
        let created = 0, updated = 0;
        for (const p of this.fixtures) {
          if (!force && !(await this.state.due(`fixtures:${p.name}`, p.schedule.fixturesEveryMin))) continue;
          await this.state.markRun(`fixtures:${p.name}`);
          const events = await p.fetchUpcoming(p.schedule.days);
          let c = 0, u = 0;
          for (const e of events) {
            const r = await this.upsertEvent(e);
            if (r === 'created') c++;
            else if (r === 'updated') u++;
          }
          created += c;
          updated += u;
          this.log.log(`${p.name}: отримано ${events.length}, створено ${c}, оновлено ${u}`);
          // для нових футбольних подій одразу пробуємо взяти реальні коефіцієнти
          if (c && p.sports.includes('football')) await this.state.set('last:odds:source', 0);
        }
        return { created, updated };
      })) ?? { created: 0, updated: 0 }
    );
  }

  private async upsertEvent(e: ProviderEvent) {
    const sport = await this.prisma.sport.findUnique({ where: { code: e.sport } });
    if (!sport) return 'skipped';
    const existing = await this.prisma.event.findUnique({
      where: { provider_externalId: { provider: e.provider, externalId: e.externalId } },
    });

    if (!existing) {
      // нові події створюємо, лише якщо до старту ще хоча б 5 хв
      if (e.status !== 'SCHEDULED' || e.startsAt.getTime() <= Date.now() + 5 * 60_000) return 'skipped';
      const tournament = await this.prisma.tournament.upsert({
        where: { provider_externalId: { provider: e.provider, externalId: e.tournament.externalId } },
        create: {
          sportId: sport.id,
          name: e.tournament.name,
          country: e.tournament.country,
          provider: e.provider,
          externalId: e.tournament.externalId,
        },
        update: {},
      });
      const markets = modelMarkets(e, this.ratings[e.sport]);
      await this.prisma.$transaction(async (tx) => {
        const ev = await tx.event.create({
          data: {
            sportId: sport.id,
            tournamentId: tournament.id,
            home: e.home,
            away: e.away,
            startsAt: e.startsAt,
            bestOf: e.bestOf,
            provider: e.provider,
            externalId: e.externalId,
            source: 'API',
          },
        });
        await this.builder.create(tx, ev.id, markets, tournament.margin ?? sport.margin);
      });
      return 'created';
    }

    if (existing.status !== 'SCHEDULED') return 'unchanged';
    // матч скасовано чи перенесено на невідомо коли, ставки повертаються
    if (e.status === 'CANCELLED') {
      await this.settlement.cancelEvent(existing.id);
      return 'updated';
    }
    // матч перенесли, оновлюємо час початку
    if (e.status === 'SCHEDULED' && existing.startsAt.getTime() !== e.startsAt.getTime()) {
      await this.prisma.event.update({ where: { id: existing.id }, data: { startsAt: e.startsAt } });
      return 'updated';
    }
    return 'unchanged';
  }

  // коефіцієнти

  /**
   * оновлення базових імовірностей майбутніх подій:
   *  - футбол з джерел коефіцієнтів (кожне саме вирішує, чи дозволяє ліміт)
   *  - події без джерела (кіберспорт, УПЛ) з моделі, коли оновились рейтинги
   * після цього ринки перераховуються з урахуванням маржі й обсягів ставок
   */
  async syncOdds(force = false) {
    return this.once('odds', async () => {
      let changed = 0;
      if (this.odds.length && (force || (await this.state.due('odds:source', ODDS_EVERY_MIN)))) {
        await this.state.markRun('odds:source');
        changed += await this.applySourceOdds();
      }
      if (await this.state.due('odds:model', RATINGS_EVERY_MIN)) {
        await this.state.markRun('odds:model');
        changed += await this.applyModelOdds();
      }
      if (changed) this.log.log(`Оновлено коефіцієнтів: ${changed}`);
      return changed;
    });
  }

  private async applySourceOdds() {
    const events = await this.prisma.event.findMany({
      where: { status: 'SCHEDULED', source: 'API', startsAt: { gt: new Date() }, sport: { code: 'football' } },
      include: { tournament: true },
    });
    if (!events.length) return 0;
    const req: OddsRequestEvent[] = events.map((e) => ({
      externalId: e.externalId ?? '',
      sport: 'football',
      leagueExternalId: e.tournament.externalId ?? '',
      home: e.home,
      away: e.away,
      startsAt: e.startsAt,
    }));
    let changed = 0;
    for (const p of this.odds) {
      const got = await p.fetchOdds(req);
      for (const e of events) {
        const real = got.get(e.externalId ?? '');
        if (!real) continue;
        changed += await this.applyBase(e.id, footballFromOdds(real));
        if (e.oddsSource !== p.name) {
          await this.prisma.event.update({ where: { id: e.id }, data: { oddsSource: p.name } });
        }
      }
    }
    return changed;
  }

  private async applyModelOdds() {
    const events = await this.prisma.event.findMany({
      where: {
        status: 'SCHEDULED',
        source: 'API',
        oddsSource: null,
        startsAt: { gt: new Date() },
      },
      include: { sport: true },
    });
    let changed = 0;
    for (const e of events) {
      const sport = e.sport.code as SportCode;
      const markets = modelMarkets({ sport, home: e.home, away: e.away, bestOf: e.bestOf ?? 3 }, this.ratings[sport]);
      changed += await this.applyBase(e.id, markets);
    }
    return changed;
  }

  private async applyBase(eventId: string, markets: ProviderMarket[]) {
    const touched = await this.prisma.$transaction((tx) => this.builder.updateBase(tx, eventId, markets));
    let n = 0;
    for (const id of touched) n += (await this.pricing.recalcMarket(id, 'SYNC')).length;
    return n;
  }

  // старт і результати

  /** на старті події прийом ставок закривається */
  async closeStarted() {
    return (
      (await this.once('close', async () => {
        const started = await this.prisma.event.findMany({
          where: { status: 'SCHEDULED', startsAt: { lte: new Date() } },
          select: { id: true },
        });
        if (!started.length) return 0;
        const ids = started.map((e) => e.id);
        await this.prisma.$transaction([
          this.prisma.event.updateMany({ where: { id: { in: ids } }, data: { status: 'STARTED' } }),
          this.prisma.market.updateMany({
            where: { eventId: { in: ids }, status: { in: ['OPEN', 'SUSPENDED'] } },
            data: { status: 'CLOSED' },
          }),
        ]);
        for (const id of ids) this.rt.broadcast('market', { eventId: id, closed: true });
        return ids.length;
      })) ?? 0
    );
  }

  /** тягне результати подій, що вже мали закінчитись, і запускає розрахунок */
  async syncResults(force = false) {
    return (
      (await this.once('results', async () => {
        const s = await this.settings.get();
        let finished = 0, cancelled = 0, autoSettled = 0;
        for (const p of this.fixtures) {
          if (!force && !(await this.state.due(`results:${p.name}`, p.schedule.resultsEveryMin))) continue;
          // питаємо лише про матчі, які вже мали б закінчитись (економимо запити)
          const started = await this.prisma.event.findMany({
            where: {
              status: 'STARTED',
              source: 'API',
              provider: p.name,
              startsAt: { lte: new Date(Date.now() - p.schedule.resultsAfterMin * 60_000) },
            },
            select: { id: true, externalId: true },
          });
          if (!started.length) continue;
          await this.state.markRun(`results:${p.name}`);
          const fresh = await p.fetchByIds(started.map((e) => e.externalId!));
          for (const f of fresh) {
            const ev = started.find((e) => e.externalId === f.externalId);
            if (!ev) continue;
            if (f.status === 'CANCELLED') {
              await this.settlement.cancelEvent(ev.id);
              cancelled++;
            } else if (f.status === 'FINISHED' && f.scoreHome != null && f.scoreAway != null) {
              await this.prisma.event.update({
                where: { id: ev.id },
                data: { status: 'FINISHED', apiScoreHome: f.scoreHome, apiScoreAway: f.scoreAway },
              });
              finished++;
              if (s.autoConfirmResults) {
                await this.settlement.confirmResult(ev.id, f.scoreHome, f.scoreAway);
                autoSettled++;
              }
            }
          }
        }
        if (finished + cancelled) {
          this.rt.toAdmins('results', { finished, cancelled });
          this.log.log(`Результати: завершено ${finished}, скасовано ${cancelled}, авторозраховано ${autoSettled}`);
        }
        return { finished, cancelled, autoSettled };
      })) ?? { finished: 0, cancelled: 0, autoSettled: 0 }
    );
  }
}
