import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { OddsChangeReason, Prisma } from '@prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { SettingsService } from '../common/settings.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { computeOdds, PricingParams, probsFromOdds } from './pricing.algorithm';

/** подія "ставку прийнято", після неї перераховуються коефіцієнти зачеплених ринків */
export const BET_PLACED = 'bet.placed';
export interface BetPlacedEvent {
  marketIds: string[];
}

export interface OddsUpdate {
  outcomeId: string;
  marketId: string;
  eventId: string;
  odds: number;
  prev: number;
}

const marketWithContext = {
  outcomes: { orderBy: { sortOrder: 'asc' } },
  event: { include: { tournament: true, sport: true } },
} satisfies Prisma.MarketInclude;

/**
 * застосовує алгоритм коефіцієнтів до даних у БД:
 * визначає маржу (ринок → турнір → дисципліна → глобальна), зберігає нові коефіцієнти
 * та історію і шле оновлення клієнтам через WebSocket
 */
@Injectable()
export class PricingService {
  private readonly log = new Logger(PricingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly rt: RealtimeGateway,
  ) {}

  /** параметри ціноутворення з налаштувань, маржу можна перевизначити */
  async params(marginOverride?: Prisma.Decimal | null): Promise<PricingParams> {
    const s = await this.settings.get();
    return {
      margin: marginOverride != null ? Number(marginOverride) : s.margin,
      alpha: s.pricingAlpha,
      maxShift: s.pricingMaxShift,
      volumeThreshold: s.pricingVolumeThreshold,
    };
  }

  /** маржа ринку з урахуванням ієрархії */
  resolveMargin(m: {
    margin: Prisma.Decimal | null;
    event: { tournament: { margin: Prisma.Decimal | null }; sport: { margin: Prisma.Decimal | null } };
  }) {
    return m.margin ?? m.event.tournament.margin ?? m.event.sport.margin ?? null;
  }

  /**
   * перераховує коефіцієнти ринку, чіпає лише виходи зі зміною ≥ 0,01;
   * повертає список змін і одразу шле їх клієнтам
   */
  async recalcMarket(marketId: string, reason: OddsChangeReason, tx?: Tx): Promise<OddsUpdate[]> {
    const db = tx ?? this.prisma;
    const m = await db.market.findUnique({ where: { id: marketId }, include: marketWithContext });
    if (!m || m.status === 'SETTLED' || m.status === 'CLOSED') return [];
    const params = await this.params(this.resolveMargin(m));
    const odds = computeOdds(
      m.outcomes.map((o) => Number(o.baseProb)),
      m.outcomes.map((o) => Number(o.stakeVolume)),
      m.winners,
      params,
    );
    const updates: OddsUpdate[] = [];
    for (let i = 0; i < m.outcomes.length; i++) {
      const o = m.outcomes[i];
      const prev = Number(o.odds);
      if (Math.abs(odds[i] - prev) < 0.01) continue;
      await db.outcome.update({ where: { id: o.id }, data: { odds: odds[i] } });
      await db.oddsHistory.create({ data: { outcomeId: o.id, odds: odds[i], reason } });
      updates.push({ outcomeId: o.id, marketId: m.id, eventId: m.eventId, odds: odds[i], prev });
    }
    if (updates.length && !tx) this.publish(updates);
    return updates;
  }

  /** перераховує всі відкриті ринки (після зміни глобальної маржі чи параметрів) */
  async recalcMany(where: Prisma.MarketWhereInput) {
    const markets = await this.prisma.market.findMany({
      where: { ...where, status: { in: ['OPEN', 'SUSPENDED'] } },
      select: { id: true },
    });
    let changed = 0;
    for (const m of markets) changed += (await this.recalcMarket(m.id, 'MANUAL')).length;
    this.log.log(`Перераховано ${markets.length} ринків, змінено ${changed} коефіцієнтів`);
    return { markets: markets.length, changed };
  }

  /**
   * ручні коефіцієнти від адміна: ставляться як є, а базові імовірності
   * перераховуються з них (без маржі), щоб наступний автоперерахунок
   * відштовхувався від нової оцінки адміна
   */
  async setManualOdds(marketId: string, odds: Record<string, number>, tx: Tx) {
    const m = await tx.market.findUniqueOrThrow({
      where: { id: marketId },
      include: { outcomes: { orderBy: { sortOrder: 'asc' } } },
    });
    const finalOdds = m.outcomes.map((o) => odds[o.id] ?? Number(o.odds));
    const probs = probsFromOdds(finalOdds, m.winners);
    const updates: OddsUpdate[] = [];
    for (let i = 0; i < m.outcomes.length; i++) {
      const o = m.outcomes[i];
      await tx.outcome.update({
        where: { id: o.id },
        data: { odds: finalOdds[i], baseProb: probs[i] },
      });
      if (Math.abs(finalOdds[i] - Number(o.odds)) >= 0.01) {
        await tx.oddsHistory.create({ data: { outcomeId: o.id, odds: finalOdds[i], reason: 'MANUAL' } });
        updates.push({ outcomeId: o.id, marketId, eventId: m.eventId, odds: finalOdds[i], prev: Number(o.odds) });
      }
    }
    return updates;
  }

  /** шле змінені коефіцієнти всім клієнтам через WebSocket */
  publish(updates: OddsUpdate[]) {
    if (updates.length) this.rt.broadcast('odds', updates);
  }

  /** після ставки перераховує ринки з автоматичним режимом */
  @OnEvent(BET_PLACED, { async: true })
  async onBetPlaced(e: BetPlacedEvent) {
    const markets = await this.prisma.market.findMany({
      where: { id: { in: e.marketIds }, autoPricing: true, status: 'OPEN' },
      select: { id: true },
    });
    for (const m of markets) {
      try {
        await this.recalcMarket(m.id, 'AUTO');
      } catch (err) {
        this.log.error(`Помилка перерахунку ринку ${m.id}: ${(err as Error).message}`);
      }
    }
  }
}
