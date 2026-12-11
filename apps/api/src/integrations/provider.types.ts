import { MarketType } from '@prisma/client';

export type SportCode = 'football' | 'cs2' | 'dota2';

/** подія у спільному для всіх джерел форматі (адаптер приводить відповідь API до нього) */
export interface ProviderEvent {
  provider: string;
  externalId: string;
  sport: SportCode;
  tournament: { externalId: string; name: string; country?: string };
  home: string;
  away: string;
  startsAt: Date;
  bestOf?: number;
  status: 'SCHEDULED' | 'LIVE' | 'FINISHED' | 'CANCELLED';
  /** футбол: голи за основний час; кіберспорт: виграні карти */
  scoreHome?: number;
  scoreAway?: number;
}

/** ринок з коефіцієнтами джерела: код виходу -> коефіцієнт (з маржею джерела) */
export interface ProviderMarket {
  type: MarketType;
  line?: number;
  odds: Record<string, number>;
}

/** завершений матч для рейтингів команд (Elo) */
export interface RatedMatch {
  home: string;
  away: string;
  /** виграні карти (або голи) */
  scoreHome: number;
  scoreAway: number;
  at: Date;
}

/**
 * розклад звернень до джерела; у безкоштовних тарифів жорсткі ліміти
 * (API-Football дає 100 запитів на добу), тому частота своя для кожного джерела
 */
export interface ProviderSchedule {
  /** як часто оновлювати розклад подій, хв */
  fixturesEveryMin: number;
  /** на скільки днів уперед завантажувати події */
  days: number;
  /** як часто перевіряти результати, хв */
  resultsEveryMin: number;
  /** через скільки хвилин після початку матчу є сенс питати результат */
  resultsAfterMin: number;
}

/** джерело розкладу й результатів (API-Football, PandaScore або тестові дані) */
export interface FixturesProvider {
  readonly name: string;
  readonly sports: SportCode[];
  readonly schedule: ProviderSchedule;
  /** майбутні події на найближчі days днів */
  fetchUpcoming(days: number): Promise<ProviderEvent[]>;
  /** актуальний стан (статус, рахунок) подій за зовнішніми id */
  fetchByIds(externalIds: string[]): Promise<ProviderEvent[]>;
  /** історія завершених матчів за days днів для рейтингів (необов'язково) */
  fetchHistory?(sport: SportCode, days: number): Promise<RatedMatch[]>;
}

/** подія, якій потрібні коефіцієнти */
export interface OddsRequestEvent {
  externalId: string;
  sport: SportCode;
  /** id ліги в API-Football, за ним шукаємо лігу в The Odds API */
  leagueExternalId: string;
  home: string;
  away: string;
  startsAt: Date;
}

/** джерело коефіцієнтів (The Odds API) */
export interface OddsProvider {
  readonly name: string;
  /**
   * коефіцієнти для подій, які знайшлись у джерелі (ключ: externalId події).
   * джерело саме стежить за лімітом і може повернути порожній результат
   */
  fetchOdds(events: OddsRequestEvent[]): Promise<Map<string, ProviderMarket[]>>;
}

export const FIXTURES_PROVIDERS = Symbol('FIXTURES_PROVIDERS');
export const ODDS_PROVIDERS = Symbol('ODDS_PROVIDERS');
