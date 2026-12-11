import { Injectable } from '@nestjs/common';
import { MarketType, Prisma } from '@prisma/client';
import { Tx } from '../common/prisma.service';
import { ProviderMarket } from '../integrations/provider.types';
import { computeOdds, probsFromOdds } from './pricing.algorithm';
import { PricingService } from './pricing.service';

/** порядок і склад виходів для кожного типу ринку */
export const MARKET_OUTCOMES: Record<MarketType, { codes: string[]; winners: number; order: number }> = {
  MATCH_RESULT: { codes: ['HOME', 'DRAW', 'AWAY'], winners: 1, order: 0 },
  MATCH_WINNER: { codes: ['HOME', 'AWAY'], winners: 1, order: 0 },
  DOUBLE_CHANCE: { codes: ['1X', '12', 'X2'], winners: 2, order: 1 },
  TOTAL: { codes: ['OVER', 'UNDER'], winners: 1, order: 2 },
  HANDICAP: { codes: ['HOME', 'AWAY'], winners: 1, order: 3 },
};

/** створює ринки події зі стартових коефіцієнтів джерела */
@Injectable()
export class MarketsBuilder {
  constructor(private readonly pricing: PricingService) {}

  async create(
    tx: Tx,
    eventId: string,
    markets: ProviderMarket[],
    margin: Prisma.Decimal | null,
  ) {
    const params = await this.pricing.params(margin);
    for (const pm of markets) {
      const def = MARKET_OUTCOMES[pm.type];
      const codes = def.codes.filter((c) => pm.odds[c] > 1);
      if (codes.length !== def.codes.length) continue; // неповний ринок не створюємо
      // базові імовірності без маржі джерела
      const base = probsFromOdds(codes.map((c) => pm.odds[c]), def.winners);
      const odds = computeOdds(base, base.map(() => 0), def.winners, params);
      await tx.market.create({
        data: {
          eventId,
          type: pm.type,
          line: pm.line ?? null,
          winners: def.winners,
          sortOrder: def.order,
          outcomes: {
            create: codes.map((code, i) => ({
              code,
              baseProb: base[i],
              odds: odds[i],
              sortOrder: i,
              history: { create: { odds: odds[i], reason: 'INITIAL' } },
            })),
          },
        },
      });
    }
  }

  /** оновлює базові імовірності наявних ринків з нових коефіцієнтів джерела */
  async updateBase(tx: Tx, eventId: string, markets: ProviderMarket[]) {
    const existing = await tx.market.findMany({
      where: { eventId, status: { in: ['OPEN', 'SUSPENDED'] } },
      include: { outcomes: { orderBy: { sortOrder: 'asc' } } },
    });
    const touched: string[] = [];
    for (const pm of markets) {
      const m = existing.find(
        (x) => x.type === pm.type && (pm.line == null || Number(x.line) === pm.line),
      );
      if (!m) continue;
      if (!m.outcomes.every((o) => pm.odds[o.code] > 1)) continue;
      const base = probsFromOdds(m.outcomes.map((o) => pm.odds[o.code]), m.winners);
      for (let i = 0; i < m.outcomes.length; i++) {
        if (Math.abs(Number(m.outcomes[i].baseProb) - base[i]) > 1e-6) {
          await tx.outcome.update({ where: { id: m.outcomes[i].id }, data: { baseProb: base[i] } });
        }
      }
      touched.push(m.id);
    }
    return touched;
  }
}
