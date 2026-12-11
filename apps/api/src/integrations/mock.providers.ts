import { FixturesProvider, ProviderEvent, ProviderSchedule, SportCode } from './provider.types';
import { esportMapProb, footballModel, hash, rng } from './odds.model';

/**
 * тестові адаптери: генерують розклад, коефіцієнти й результати без зовнішніх API.
 * події детерміновані (залежать лише від часового слоту), тож повторна синхронізація
 * не плодить дублікатів, а результат матчу завжди той самий
 */

interface MockTournament {
  id: string;
  name: string;
  country?: string;
  teams: string[];
}

const DATA: Record<SportCode, { everyHours: number; offsetMin: number; tournaments: MockTournament[] }> = {
  football: {
    everyHours: 2,
    offsetMin: 0,
    tournaments: [
      {
        id: 'upl',
        name: 'Прем\'єр-ліга України',
        country: 'Україна',
        teams: ['Шахтар', 'Динамо Київ', 'Дніпро-1', 'Зоря', 'Полісся', 'Кривбас', 'Олександрія', 'Ворскла', 'Рух Львів', 'Металіст 1925'],
      },
      {
        id: 'epl',
        name: 'Англія. Прем\'єр-ліга',
        country: 'Англія',
        teams: ['Arsenal', 'Manchester City', 'Liverpool', 'Chelsea', 'Tottenham', 'Manchester United', 'Newcastle', 'Aston Villa', 'Brighton', 'West Ham'],
      },
      {
        id: 'laliga',
        name: 'Іспанія. Ла Ліга',
        country: 'Іспанія',
        teams: ['Real Madrid', 'Barcelona', 'Atletico Madrid', 'Real Sociedad', 'Villarreal', 'Real Betis', 'Sevilla', 'Athletic Bilbao', 'Valencia', 'Girona'],
      },
      {
        id: 'ucl',
        name: 'Ліга чемпіонів УЄФА',
        country: 'Європа',
        teams: ['Bayern', 'PSG', 'Inter', 'Real Madrid', 'Manchester City', 'Borussia Dortmund', 'Benfica', 'Porto', 'Shakhtar Donetsk', 'Juventus'],
      },
    ],
  },
  cs2: {
    everyHours: 3,
    offsetMin: 30,
    tournaments: [
      {
        id: 'iem',
        name: 'IEM Major',
        teams: ['Natus Vincere', 'FaZe', 'Vitality', 'G2', 'Team Spirit', 'MOUZ', 'Heroic', 'Astralis', 'Virtus.pro', 'Eternal Fire'],
      },
      {
        id: 'blast',
        name: 'BLAST Premier',
        teams: ['Natus Vincere', 'FaZe', 'Vitality', 'G2', 'Complexity', 'Liquid', 'FURIA', 'Cloud9', 'Monte', 'B8'],
      },
    ],
  },
  dota2: {
    everyHours: 3,
    offsetMin: 90,
    tournaments: [
      {
        id: 'dreamleague',
        name: 'DreamLeague',
        teams: ['Team Spirit', 'Tundra Esports', 'Gaimin Gladiators', 'Team Liquid', 'BetBoom Team', 'Team Falcons', 'Xtreme Gaming', 'Natus Vincere', 'OG', 'Shopify Rebellion'],
      },
      {
        id: 'pgl',
        name: 'PGL Wallachia',
        teams: ['Team Spirit', 'Tundra Esports', 'Aurora', 'Nigma Galaxy', 'Team Liquid', 'BetBoom Team', 'HEROIC', 'Talon Esports', 'Azure Ray', 'Virtus.pro'],
      },
    ],
  },
};

const HOUR = 3600_000;
/** скільки триває матч у тестових даних (після цього є результат) */
const durationMs = (sport: SportCode, bestOf?: number) =>
  sport === 'football' ? 2 * HOUR : (bestOf ?? 3) >= 3 ? 2.5 * HOUR : HOUR;

function eventForSlot(sport: SportCode, slot: number): ProviderEvent {
  const cfg = DATA[sport];
  const r = rng(hash(`${sport}:${slot}`));
  const t = cfg.tournaments[Math.floor(r() * cfg.tournaments.length)];
  const i = Math.floor(r() * t.teams.length);
  let j = Math.floor(r() * (t.teams.length - 1));
  if (j >= i) j++;
  const bestOf = sport === 'football' ? undefined : r() < 0.3 ? 1 : 3;
  return {
    provider: 'mock',
    externalId: `${sport}-${slot}`,
    sport,
    tournament: { externalId: `${sport}-${t.id}`, name: t.name, country: t.country },
    home: t.teams[i],
    away: t.teams[j],
    startsAt: new Date(slot * cfg.everyHours * HOUR + cfg.offsetMin * 60_000),
    bestOf,
    status: 'SCHEDULED',
  };
}

/** детермінований результат матчу, узгоджений з моделлю коефіцієнтів */
function withResult(e: ProviderEvent, now: number): ProviderEvent {
  const start = e.startsAt.getTime();
  if (now < start) return e;
  const r = rng(hash(`result:${e.externalId}`));
  if (r() < 0.02) return { ...e, status: 'CANCELLED' }; // ~2 % матчів скасовуються
  if (now < start + durationMs(e.sport, e.bestOf)) return { ...e, status: 'LIVE' };

  if (e.sport === 'football') {
    const { lh, la } = footballModel(e.home, e.away);
    return { ...e, status: 'FINISHED', scoreHome: poissonSample(lh, r), scoreAway: poissonSample(la, r) };
  }
  const p = esportMapProb(e.home, e.away);
  const need = Math.ceil((e.bestOf ?? 3) / 2);
  let h = 0, a = 0;
  while (h < need && a < need) {
    if (r() < p) h++;
    else a++;
  }
  return { ...e, status: 'FINISHED', scoreHome: h, scoreAway: a };
}

function poissonSample(l: number, r: () => number) {
  const L = Math.exp(-l);
  let k = 0, p = 1;
  do {
    k++;
    p *= r();
  } while (p > L);
  return Math.min(9, k - 1);
}

/**
 * демо-джерело подій без зовнішніх API: детерміновано генерує матчі й результати,
 * щоб цикл «подія → ставка → розрахунок» працював без ключів
 */
export class MockFixturesProvider implements FixturesProvider {
  readonly name = 'mock';
  /** обмежень нема, тому оновлюємо часто, щоб цикл «ставка → результат» був швидким */
  readonly schedule: ProviderSchedule = { fixturesEveryMin: 15, days: 7, resultsEveryMin: 2, resultsAfterMin: 0 };
  constructor(readonly sports: SportCode[]) {}

  /** згенеровані події на найближчі дні */
  async fetchUpcoming(days: number): Promise<ProviderEvent[]> {
    const now = Date.now();
    const out: ProviderEvent[] = [];
    for (const sport of this.sports) {
      const step = DATA[sport].everyHours * HOUR;
      // від 6 год тому (щоб були події, що вже йдуть чи закінчились) до +days днів
      const from = Math.floor((now - 6 * HOUR) / step);
      const to = Math.floor((now + days * 24 * HOUR) / step);
      for (let slot = from; slot <= to; slot++) out.push(withResult(eventForSlot(sport, slot), now));
    }
    return out;
  }

  /** стан згенерованих подій; ті, що почались досить давно, отримують результат */
  async fetchByIds(externalIds: string[]): Promise<ProviderEvent[]> {
    const now = Date.now();
    return externalIds
      .map((id) => {
        const m = /^(football|cs2|dota2)-(-?\d+)$/.exec(id);
        if (!m || !this.sports.includes(m[1] as SportCode)) return null;
        return withResult(eventForSlot(m[1] as SportCode, Number(m[2])), now);
      })
      .filter((e): e is ProviderEvent => !!e);
  }
}
