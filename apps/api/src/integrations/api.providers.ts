import { Logger } from '@nestjs/common';
import {
  FixturesProvider,
  OddsProvider,
  OddsRequestEvent,
  ProviderEvent,
  ProviderMarket,
  ProviderSchedule,
  RatedMatch,
  SportCode,
} from './provider.types';
import { SyncState } from './sync-state';

/**
 * адаптери до реальних API, вмикаються, коли в .env є ключ.
 * кожен перетворює відповідь у спільний ProviderEvent / ProviderMarket,
 * тож заміна чи додавання джерела не чіпає решту системи.
 * у безкоштовних тарифів є ліміти, тому адаптер рахує запити (у БД через SyncState)
 * і сам не робить запит, якщо ліміт вичерпано
 */

interface HttpResult<T> {
  data: T | null;
  headers: Headers | null;
}

/** скільки разів повторювати запит при тимчасовій помилці і базова затримка (подвоюється щоразу) */
const RETRIES = 2;
const RETRY_DELAY_MS = Number(process.env.API_RETRY_DELAY_MS ?? 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** тимчасові помилки, які варто повторити: перевантаження чи збій на боці джерела */
const transient = (status: number) => status === 429 || status >= 500;

/**
 * GET до зовнішнього API з тайм-аутом 20 с.
 * мережеві збої, 429 і 5xx повторюємо до 2 разів із затримкою 1 с, потім 2 с;
 * якщо джерело так і не відповіло, повертаємо data = null, і синхронізація йде далі
 * з іншими джерелами, тож лежачий API не зупиняє систему
 */
export async function getJson<T>(url: string, headers: Record<string, string>, log: Logger): Promise<HttpResult<T>> {
  const path = url.split('?')[0];
  for (let attempt = 0; ; attempt++) {
    let retry = false;
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return { data: (await res.json()) as T, headers: res.headers };
      log.warn(`${path} → HTTP ${res.status}`);
      if (!transient(res.status)) return { data: null, headers: res.headers };
      retry = true;
      if (attempt >= RETRIES) return { data: null, headers: res.headers };
    } catch (e) {
      log.warn(`${path} → ${(e as Error).message}`);
      retry = true;
      if (attempt >= RETRIES) return { data: null, headers: null };
    }
    if (retry) await sleep(RETRY_DELAY_MS * 2 ** attempt);
  }
}

const chunk = <T>(arr: T[], n: number) =>
  Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// футбол: API-Football

/** ліги, які завантажуємо (id в API-Football) */
export const FOOTBALL_LEAGUES: Record<number, string> = {
  2: 'Ліга чемпіонів УЄФА',
  3: 'Ліга Європи УЄФА',
  848: 'Ліга конференцій УЄФА',
  333: 'Прем’єр-ліга України',
  39: 'Англія. Прем’єр-ліга',
  140: 'Іспанія. Ла Ліга',
  135: 'Італія. Серія A',
  78: 'Німеччина. Бундесліга',
  61: 'Франція. Ліга 1',
};

/** безкоштовний тариф дає 100 запитів на добу, 10 лишаємо на ручні дії й запас */
const AF_DAILY_LIMIT = 100;
const AF_DAILY_SAFE = 90;

interface AfFixture {
  fixture: { id: number; date: string; status: { short: string } };
  league: { id: number; name: string; country: string };
  teams: { home: { name: string }; away: { name: string } };
  score: { fulltime: { home: number | null; away: number | null } };
}

/**
 * розклад і результати футболу з API-Football (безкоштовно: 100 запитів на добу,
 * лише вчора/сьогодні/завтра); лічильник у БД, на 90-му запиті адаптер зупиняється
 */
export class ApiFootballProvider implements FixturesProvider {
  readonly name = 'api-football';
  readonly sports: SportCode[] = ['football'];
  /**
   * тариф дає лише вчора/сьогодні/завтра, тому розклад тягнемо на 2 дні
   * раз на 4 год (12 запитів на добу), а результати кожні 15 хв і лише для матчів, що вже мали закінчитись
   */
  readonly schedule: ProviderSchedule = { fixturesEveryMin: 240, days: 2, resultsEveryMin: 15, resultsAfterMin: 105 };
  private readonly log = new Logger('ApiFootball');
  private readonly base = 'https://v3.football.api-sports.io';

  constructor(
    private readonly key: string,
    private readonly state: SyncState,
  ) {}

  /** запит з урахуванням добового ліміту */
  private async request<T>(path: string): Promise<T | null> {
    const dayKey = this.state.dayKey('af');
    const used = await this.state.get<number>(dayKey, 0);
    if (used >= AF_DAILY_SAFE) {
      this.log.warn(`Добовий ліміт запитів вичерпано (${used}/${AF_DAILY_LIMIT}), запит пропущено: ${path}`);
      return null;
    }
    const r = await getJson<{ response: T; errors: unknown }>(`${this.base}${path}`, { 'x-apisports-key': this.key }, this.log);
    // API віддає точний залишок у заголовку, підганяємо лічильник під нього
    const remaining = Number(r.headers?.get('x-ratelimit-requests-remaining'));
    await this.state.set(dayKey, Number.isFinite(remaining) ? AF_DAILY_LIMIT - remaining : used + 1);
    const errors = r.data?.errors;
    if (errors && (Array.isArray(errors) ? errors.length : Object.keys(errors).length)) {
      this.log.warn(`${path}: ${JSON.stringify(errors)}`);
      return null;
    }
    return r.data?.response ?? null;
  }

  /** матчі відстежуваних турнірів на найближчі дні (один запит на день) */
  async fetchUpcoming(days: number) {
    const out: ProviderEvent[] = [];
    for (let d = 0; d < Math.min(days, 7); d++) {
      const date = new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10);
      const list = await this.request<AfFixture[]>(`/fixtures?date=${date}`);
      if (!list) break; // ліміт або помилка, решту днів доберемо наступного разу
      for (const f of list) if (f.league.id in FOOTBALL_LEAGUES) out.push(this.map(f));
    }
    return out;
  }

  /** актуальні статуси й рахунки матчів за id (до 20 за запит) */
  async fetchByIds(ids: string[]) {
    const out: ProviderEvent[] = [];
    for (const part of chunk(ids, 20)) {
      const list = await this.request<AfFixture[]>(`/fixtures?ids=${part.join('-')}`);
      out.push(...(list ?? []).map((f) => this.map(f)));
    }
    return out;
  }

  private map(f: AfFixture): ProviderEvent {
    const s = f.fixture.status.short;
    const status: ProviderEvent['status'] = ['NS', 'TBD'].includes(s)
      ? 'SCHEDULED'
      : ['FT', 'AET', 'PEN'].includes(s)
        ? 'FINISHED'
        : ['PST', 'CANC', 'ABD', 'AWD', 'WO'].includes(s)
          ? 'CANCELLED'
          : 'LIVE';
    return {
      provider: this.name,
      externalId: String(f.fixture.id),
      sport: 'football',
      tournament: {
        externalId: String(f.league.id),
        name: FOOTBALL_LEAGUES[f.league.id] ?? f.league.name,
        country: f.league.country,
      },
      home: f.teams.home.name,
      away: f.teams.away.name,
      startsAt: new Date(f.fixture.date),
      status,
      // ставки рахуються за основним часом
      scoreHome: f.score.fulltime.home ?? undefined,
      scoreAway: f.score.fulltime.away ?? undefined,
    };
  }
}

// кіберспорт: PandaScore (CS2, Dota 2)

interface PsMatch {
  id: number;
  begin_at: string | null;
  scheduled_at: string | null;
  status: 'not_started' | 'running' | 'finished' | 'canceled' | 'postponed';
  forfeit: boolean;
  number_of_games: number;
  opponents: { opponent: { id: number; name: string } }[];
  results: { team_id: number; score: number }[];
  league: { id: number; name: string };
  serie: { id: number; full_name: string | null };
  tournament: { tier: string | null };
}

const PS_GAME: Record<'cs2' | 'dota2', string> = { cs2: 'csgo', dota2: 'dota2' };
/** рівні турнірів, що йдуть у лінію (d аматорські, їх пропускаємо) */
const PS_TIERS = ['s', 'a', 'b', 'c'];

/**
 * розклад і результати CS2 та Dota 2 з PandaScore (турніри рівнів S/A/B/C);
 * історія матчів за 120 днів іде на рейтинги Elo
 */
export class PandaScoreProvider implements FixturesProvider {
  readonly name = 'pandascore';
  readonly sports: SportCode[] = ['cs2', 'dota2'];
  /** ліміт 1000 запитів на годину, можна оновлювати часто */
  readonly schedule: ProviderSchedule = { fixturesEveryMin: 30, days: 7, resultsEveryMin: 5, resultsAfterMin: 20 };
  private readonly log = new Logger('PandaScore');
  private readonly base = 'https://api.pandascore.co';
  private remaining = 1000;

  constructor(private readonly key: string) {}

  private async request<T>(path: string): Promise<T | null> {
    if (this.remaining < 50) {
      this.log.warn(`Годинний ліміт майже вичерпано (${this.remaining}), запит пропущено`);
      return null;
    }
    const r = await getJson<T>(`${this.base}${path}`, { Authorization: `Bearer ${this.key}`, Accept: 'application/json' }, this.log);
    const rem = Number(r.headers?.get('x-rate-limit-remaining'));
    if (Number.isFinite(rem)) this.remaining = rem;
    return r.data;
  }

  /** сторінки списку матчів (по 100) */
  private async pages(path: string, maxPages: number) {
    const out: PsMatch[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const list = await this.request<PsMatch[]>(`${path}&per_page=100&page=${page}`);
      if (!list) break;
      out.push(...list);
      if (list.length < 100) break;
    }
    return out;
  }

  async fetchUpcoming(days: number) {
    const out: ProviderEvent[] = [];
    const from = new Date().toISOString();
    const to = new Date(Date.now() + days * 86400_000).toISOString();
    for (const sport of ['cs2', 'dota2'] as const) {
      const list = await this.pages(
        `/${PS_GAME[sport]}/matches/upcoming?range[scheduled_at]=${from},${to}&sort=scheduled_at`,
        5,
      );
      for (const m of list) {
        if (!PS_TIERS.includes(m.tournament?.tier ?? 'd')) continue;
        const e = this.map(m, sport);
        if (e) out.push(e);
      }
    }
    return out;
  }

  async fetchByIds(ids: string[]) {
    const out: ProviderEvent[] = [];
    for (const sport of ['cs2', 'dota2'] as const) {
      const own = ids.filter((id) => id.startsWith(`${sport}:`)).map((id) => id.split(':')[1]);
      for (const part of chunk(own, 50)) {
        const list = await this.request<PsMatch[]>(
          `/${PS_GAME[sport]}/matches?filter[id]=${part.join(',')}&per_page=100`,
        );
        for (const m of list ?? []) {
          const e = this.map(m, sport);
          if (e) out.push(e);
        }
      }
    }
    return out;
  }

  /** завершені матчі за days днів (усі рівні) для рейтингів Elo */
  async fetchHistory(sport: SportCode, days: number): Promise<RatedMatch[]> {
    if (sport === 'football') return [];
    const from = new Date(Date.now() - days * 86400_000).toISOString();
    const to = new Date().toISOString();
    const list = await this.pages(
      `/${PS_GAME[sport]}/matches/past?filter[status]=finished&range[begin_at]=${from},${to}&sort=begin_at`,
      60,
    );
    const out: RatedMatch[] = [];
    for (const m of list) {
      if (m.forfeit || m.opponents.length !== 2 || !m.begin_at) continue;
      const [h, a] = m.opponents.map((o) => o.opponent);
      const sh = m.results.find((r) => r.team_id === h.id)?.score;
      const sa = m.results.find((r) => r.team_id === a.id)?.score;
      if (sh == null || sa == null || sh + sa === 0) continue;
      out.push({ home: h.name, away: a.name, scoreHome: sh, scoreAway: sa, at: new Date(m.begin_at) });
    }
    return out;
  }

  private map(m: PsMatch, sport: 'cs2' | 'dota2'): ProviderEvent | null {
    if (m.opponents.length !== 2) return null; // суперники ще не відомі
    const [h, a] = m.opponents.map((o) => o.opponent);
    const score = (id: number) => m.results.find((r) => r.team_id === id)?.score;
    const status: ProviderEvent['status'] =
      m.status === 'not_started' ? 'SCHEDULED'
        : m.status === 'running' ? 'LIVE'
          // технічна поразка, ставки повертаються
          : m.status === 'finished' && !m.forfeit ? 'FINISHED'
            : 'CANCELLED';
    return {
      provider: this.name,
      // в id є дисципліна, бо id матчів CS2 і Dota 2 можуть збігатися
      externalId: `${sport}:${m.id}`,
      sport,
      tournament: {
        externalId: `${sport}:${m.serie?.id ?? m.league.id}`,
        name: m.serie?.full_name ? `${m.league.name} ${m.serie.full_name}` : m.league.name,
      },
      home: h.name,
      away: a.name,
      startsAt: new Date(m.begin_at ?? m.scheduled_at ?? Date.now()),
      bestOf: m.number_of_games,
      status,
      scoreHome: score(h.id),
      scoreAway: score(a.id),
    };
  }
}

// коефіцієнти футболу: The Odds API

/** відповідність ліг API-Football ключам The Odds API (для УПЛ коефіцієнтів нема, працює модель) */
const ODDS_SPORT_KEYS: Record<string, string> = {
  '2': 'soccer_uefa_champs_league',
  '3': 'soccer_uefa_europa_league',
  '848': 'soccer_uefa_europa_conference_league',
  '39': 'soccer_epl',
  '140': 'soccer_spain_la_liga',
  '135': 'soccer_italy_serie_a',
  '78': 'soccer_germany_bundesliga',
  '61': 'soccer_france_ligue_one',
};

/** безкоштовно 500 кредитів на місяць; запит з 2 ринками (h2h, totals) і 1 регіоном коштує 2 кредити */
const ODDS_MONTHLY = 500;
const ODDS_CALL_COST = 2;
/** одну лігу оновлюємо не частіше, ніж раз на 12 год */
const ODDS_LEAGUE_INTERVAL_MIN = 12 * 60;
/** беремо лише ліги з матчами в найближчі 3 доби */
const ODDS_HORIZON_MS = 3 * 86400_000;

interface OddsApiEvent {
  id: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: {
    key: string;
    markets: { key: 'h2h' | 'totals'; outcomes: { name: string; price: number; point?: number }[] }[];
  }[];
}

/** нормалізуємо назву команди, щоб зіставляти події з різних джерел */
const norm = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(fc|cf|afc|sc|ac|as|ss|ssc|club|de|the|cd|ud|rc|rcd|sv|vfb|vfl|tsg|1\.)\b/g, '')
    .replace(/[^a-z0-9]/g, '');

const sameTeam = (a: string, b: string) => {
  const x = norm(a), y = norm(b);
  return x === y || (x.length > 3 && y.length > 3 && (x.includes(y) || y.includes(x)));
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** коефіцієнти футболу з The Odds API (500 кредитів на місяць) */
export class TheOddsApiProvider implements OddsProvider {
  readonly name = 'the-odds-api';
  private readonly log = new Logger('TheOddsApi');

  constructor(
    private readonly key: string,
    private readonly state: SyncState,
  ) {}

  /**
   * добовий бюджет кредитів: залишок, рівно поділений до кінця місяця;
   * залишок беремо із заголовка x-requests-remaining останньої відповіді
   */
  private async budget() {
    const remaining = await this.state.get<number>('odds:remaining', ODDS_MONTHLY);
    const now = new Date();
    const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const daysLeft = Math.max(1, Math.ceil((monthEnd.getTime() - now.getTime()) / 86400_000));
    const spentToday = await this.state.get<number>(this.state.dayKey('odds'), 0);
    return { remaining, allowance: Math.floor(remaining / daysLeft) - spentToday };
  }

  /**
   * медіанні коефіцієнти букмекерів для подій на 3 дні вперед; платні запити йдуть у межах
   * денної частки місячної квоти, кожна ліга не частіше ніж раз на 12 год; спершу
   * безкоштовно перевіряємо, чи є подія в The Odds API
   * @returns ринки за зовнішнім id події
   */
  async fetchOdds(events: OddsRequestEvent[]) {
    const map = new Map<string, ProviderMarket[]>();
    const soon = Date.now() + ODDS_HORIZON_MS;
    // спершу ліги з найближчими матчами
    const leagues = new Map<string, number>();
    for (const e of events) {
      const key = ODDS_SPORT_KEYS[e.leagueExternalId];
      if (!key || e.startsAt.getTime() > soon) continue;
      leagues.set(key, Math.min(leagues.get(key) ?? Infinity, e.startsAt.getTime()));
    }
    const order = [...leagues.entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k);

    for (const sportKey of order) {
      const last = await this.state.get<number>(`odds:last:${sportKey}`, 0);
      if (Date.now() - last < ODDS_LEAGUE_INTERVAL_MIN * 60_000) continue;
      // безкоштовна перевірка (список подій кредитів не їсть): чи є в лізі наші матчі
      const list = await getJson<OddsApiEvent[]>(
        `https://api.the-odds-api.com/v4/sports/${sportKey}/events?apiKey=${this.key}`,
        {},
        this.log,
      );
      if (list.data && !list.data.some((oe) => this.match(events, oe))) {
        await this.state.set(`odds:last:${sportKey}`, Date.now());
        continue;
      }
      const { remaining, allowance } = await this.budget();
      if (allowance < ODDS_CALL_COST || remaining < ODDS_CALL_COST) {
        this.log.log(`Добовий бюджет кредитів вичерпано (залишок на місяць: ${remaining}), ${sportKey} – пізніше`);
        break;
      }
      const r = await getJson<OddsApiEvent[]>(
        `https://api.the-odds-api.com/v4/sports/${sportKey}/odds?apiKey=${this.key}&regions=eu&markets=h2h,totals&oddsFormat=decimal`,
        {},
        this.log,
      );
      const rem = Number(r.headers?.get('x-requests-remaining'));
      const cost = Number(r.headers?.get('x-requests-last') ?? ODDS_CALL_COST);
      if (Number.isFinite(rem)) await this.state.set('odds:remaining', rem);
      const dayKey = this.state.dayKey('odds');
      await this.state.set(dayKey, (await this.state.get<number>(dayKey, 0)) + (Number.isFinite(cost) ? cost : ODDS_CALL_COST));
      await this.state.set(`odds:last:${sportKey}`, Date.now());

      let matched = 0;
      for (const oe of r.data ?? []) {
        const e = this.match(events, oe);
        const markets = e && this.markets(oe);
        if (e && markets?.length) {
          map.set(e.externalId, markets);
          matched++;
        }
      }
      this.log.log(`${sportKey}: подій у джерелі ${r.data?.length ?? 0}, зіставлено ${matched}; залишок кредитів ${Number.isFinite(rem) ? rem : '?'}`);
    }
    return map;
  }

  /** зіставлення події: старт ±15 хв і збіг хоча б однієї команди, або ±2 год і обох */
  private match(events: OddsRequestEvent[], oe: OddsApiEvent) {
    const t = Date.parse(oe.commence_time);
    return events.find((f) => {
      const dt = Math.abs(f.startsAt.getTime() - t);
      const h = sameTeam(f.home, oe.home_team), a = sameTeam(f.away, oe.away_team);
      return (dt <= 15 * 60_000 && (h || a)) || (dt <= 2 * 3600_000 && h && a);
    });
  }

  /** медіана коефіцієнтів серед букмекерів, вона стійкіша до викидів, ніж один букмекер */
  private markets(oe: OddsApiEvent): ProviderMarket[] {
    const collect = (market: 'h2h' | 'totals', name: string, point?: number) =>
      oe.bookmakers.flatMap((b) =>
        b.markets.filter((m) => m.key === market)
          .flatMap((m) => m.outcomes.filter((o) => o.name === name && (point == null || o.point === point)))
          .map((o) => o.price),
      );
    const out: ProviderMarket[] = [];
    const home = collect('h2h', oe.home_team), draw = collect('h2h', 'Draw'), away = collect('h2h', oe.away_team);
    if (home.length && draw.length && away.length) {
      out.push({ type: 'MATCH_RESULT', odds: { HOME: median(home), DRAW: median(draw), AWAY: median(away) } });
    }
    const over = collect('totals', 'Over', 2.5), under = collect('totals', 'Under', 2.5);
    if (over.length && under.length) {
      out.push({ type: 'TOTAL', line: 2.5, odds: { OVER: median(over), UNDER: median(under) } });
    }
    return out;
  }
}
