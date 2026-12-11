import { ProviderEvent, ProviderMarket, RatedMatch } from './provider.types';

/**
 * статистична модель коефіцієнтів, потрібна для:
 *  - кіберспорту (безкоштовні джерела не дають коефіцієнтів): рейтинги Elo
 *    з історії реальних матчів PandaScore
 *  - футболу: з реальних 1X2/тоталу (The Odds API) узгоджено виводимо решту ринків
 *    (подвійний шанс, фора), а для ліг без коефіцієнтів рахуємо з рейтингів
 *  - тестових адаптерів, коли ключів API нема
 */

/** рейтинги команд: назва -> Elo */
export type Ratings = Record<string, number>;

/** детермінований псевдовипадковий генератор (mulberry32) від числового зерна */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** детермінований хеш рядка (FNV-1a), щоб «випадкові» величини моделі були стабільні для тих самих команд */
export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * стартова сила відомих команд (шкала Elo): база для рейтингів і тестових даних.
 * невідома команда отримує нейтральні 1500
 */
const STRENGTH: Ratings = {
  // футбол
  'Real Madrid': 1880, 'Manchester City': 1870, Bayern: 1860, 'Bayern München': 1860, Arsenal: 1850,
  Liverpool: 1850, Barcelona: 1840, Inter: 1830, PSG: 1830, 'Paris Saint Germain': 1830,
  'Atletico Madrid': 1780, 'Borussia Dortmund': 1760, Juventus: 1760, Chelsea: 1750, Napoli: 1760,
  Newcastle: 1740, 'Aston Villa': 1740, Tottenham: 1730, 'Manchester United': 1720, Benfica: 1730,
  Porto: 1720, 'FC Porto': 1720, 'Bayer Leverkusen': 1790, 'AC Milan': 1750, Atalanta: 1750,
  Brighton: 1700, 'West Ham': 1680, Villarreal: 1690, 'Real Sociedad': 1690, 'Athletic Club': 1700,
  'Athletic Bilbao': 1700, Girona: 1680, 'Real Betis': 1670, Sevilla: 1660, Valencia: 1650,
  'Shakhtar Donetsk': 1690, 'Dynamo Kyiv': 1680, 'Шахтар': 1700, 'Динамо Київ': 1700, 'Полісся': 1620,
  'Кривбас': 1610, 'Дніпро-1': 1590, 'Зоря': 1600, 'Олександрія': 1590, 'Рух Львів': 1570,
  'Металіст 1925': 1570, 'Ворскла': 1550,
  // назви УПЛ як в API-Football
  'Polissya': 1640, 'Kryvbas KR': 1610, 'Karpaty': 1580, 'FC Kharkiv': 1500, "Obolon'-Brovar": 1520,
  'Zorya Luhansk': 1590, 'FC Oleksandriya': 1580, 'Rukh Lviv': 1560, 'Metalist 1925': 1570, 'Veres Rivne': 1540,
  'Kolos Kovalivka': 1560, 'LNZ Cherkasy': 1570, 'Inhulets': 1510, 'Epitsentr Kamianets-Podilskyi': 1500,
  'Kudrivka': 1500, 'Poltava': 1490, 'SC Poltava': 1490,
  // cs2
  Vitality: 1800, 'Natus Vincere': 1780, MOUZ: 1760, FaZe: 1740, 'Team Spirit': 1760, Spirit: 1760,
  G2: 1740, Heroic: 1700, 'Virtus.pro': 1690, Astralis: 1680, 'Eternal Fire': 1690, Liquid: 1680,
  FURIA: 1670, Complexity: 1650, Cloud9: 1650, Monte: 1630, B8: 1640,
  // dota 2
  'Tundra Esports': 1770, 'Gaimin Gladiators': 1760, 'Team Liquid': 1760, 'BetBoom Team': 1740,
  'Team Falcons': 1760, 'Xtreme Gaming': 1730, Aurora: 1720, OG: 1680, 'Shopify Rebellion': 1690,
  'Nigma Galaxy': 1670, HEROIC: 1680, 'Talon Esports': 1660, 'Azure Ray': 1690,
};

/** рейтинг команди: з історії матчів, інакше стартовий, інакше нейтральний */
export const rating = (team: string, ratings?: Ratings) => ratings?.[team] ?? STRENGTH[team] ?? 1500;

/** імовірність перемоги A над B за різницею рейтингів (формула Elo) */
const eloWin = (a: number, b: number) => 1 / (1 + 10 ** ((b - a) / 400));

/**
 * рейтинги Elo з історії матчів (у хронологічному порядку).
 * фактичний результат це частка виграних карт (2:1 → 0,67), тож рейтинг показує силу на одній карті,
 * а саме це й треба для ймовірностей серій BO1/BO3/BO5
 */
export function computeElo(matches: RatedMatch[], k = 32): Ratings {
  const r: Ratings = {};
  const played: Record<string, number> = {};
  const get = (t: string) => (r[t] ??= rating(t));
  for (const m of [...matches].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const games = m.scoreHome + m.scoreAway;
    if (!games) continue;
    const rh = get(m.home), ra = get(m.away);
    const expected = eloWin(rh, ra);
    const actual = m.scoreHome / games;
    // вага результату росте з кількістю зіграних карт (BO3 інформативніший за BO1)
    const delta = k * Math.sqrt(games) * (actual - expected);
    r[m.home] = rh + delta;
    r[m.away] = ra - delta;
    played[m.home] = (played[m.home] ?? 0) + 1;
    played[m.away] = (played[m.away] ?? 0) + 1;
  }
  // на малій вибірці рейтинг ненадійний: якщо матчів < 15, тягнемо його до стартового
  for (const t of Object.keys(r)) {
    const w = Math.min(1, (played[t] ?? 0) / 15);
    r[t] = Math.round(rating(t) + (r[t] - rating(t)) * w);
  }
  return r;
}

const SOURCE_MARGIN = 0.05;
/** перетворює "чесні" імовірності на коефіцієнти з маржею джерела 5 % */
const toOdds = (probs: Record<string, number>) => {
  const out: Record<string, number> = {};
  for (const [k, p] of Object.entries(probs)) {
    out[k] = Math.max(1.01, Math.round((1 / (Math.max(p, 0.001) * (1 + SOURCE_MARGIN))) * 100) / 100);
  }
  return out;
};

/** імовірності без маржі з коефіцієнтів (нормування 1/k) */
const fairProbs = (odds: Record<string, number>) => {
  const inv = Object.fromEntries(Object.entries(odds).map(([k, v]) => [k, 1 / v]));
  const s = Object.values(inv).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(inv).map(([k, v]) => [k, v / s]));
};

// футбол

/** очікувані голи з рейтингів (+60 за власне поле) */
export function footballModel(home: string, away: string, ratings?: Ratings) {
  const diff = (rating(home, ratings) + 60 - rating(away, ratings)) / 400;
  const lh = Math.max(0.3, 1.35 + 0.9 * diff);
  const la = Math.max(0.3, 1.1 - 0.9 * diff);
  return { lh, la };
}

function poisson(k: number, l: number) {
  let f = 1;
  for (let i = 2; i <= k; i++) f *= i;
  return (Math.exp(-l) * l ** k) / f;
}

/** імовірності футбольних ринків з очікуваних голів (сітка рахунків 0..10) */
export function footballProbs(lh: number, la: number) {
  let pH = 0, pD = 0, pA = 0, pOver = 0, pH15 = 0;
  for (let h = 0; h <= 10; h++) {
    for (let a = 0; a <= 10; a++) {
      const p = poisson(h, lh) * poisson(a, la);
      if (h > a) pH += p;
      else if (h === a) pD += p;
      else pA += p;
      if (h + a > 2.5) pOver += p;
      if (h - a > 1.5) pH15 += p;
    }
  }
  const s = pH + pD + pA;
  return { pH: pH / s, pD: pD / s, pA: pA / s, pOver: pOver / s, pH15: pH15 / s };
}

function footballMarketsFromLambda(lh: number, la: number): ProviderMarket[] {
  const p = footballProbs(lh, la);
  return [
    { type: 'MATCH_RESULT', odds: toOdds({ HOME: p.pH, DRAW: p.pD, AWAY: p.pA }) },
    { type: 'DOUBLE_CHANCE', odds: toOdds({ '1X': p.pH + p.pD, '12': p.pH + p.pA, X2: p.pD + p.pA }) },
    { type: 'TOTAL', line: 2.5, odds: toOdds({ OVER: p.pOver, UNDER: 1 - p.pOver }) },
    { type: 'HANDICAP', line: -1.5, odds: toOdds({ HOME: p.pH15, AWAY: 1 - p.pH15 }) },
  ];
}

/** ринки футбольного матчу за Пуассоном на основі рейтингів */
export function footballMarkets(home: string, away: string, ratings?: Ratings): ProviderMarket[] {
  const { lh, la } = footballModel(home, away, ratings);
  return footballMarketsFromLambda(lh, la);
}

/**
 * узгоджений набір футбольних ринків з реальних коефіцієнтів.
 * підбираємо очікувані голи (λ господарів і гостей), за яких Пуассон найкраще відтворює
 * ринкові ймовірності 1X2 і тоталу, і з них виводимо фору та (якщо в джерелі нема) тотал.
 * ринки з джерела лишаються як є, подвійний шанс рахуємо прямо з 1X2
 */
export function footballFromOdds(real: ProviderMarket[]): ProviderMarket[] {
  const mr = real.find((m) => m.type === 'MATCH_RESULT');
  if (!mr) return real;
  const p = fairProbs(mr.odds);
  const tot = real.find((m) => m.type === 'TOTAL' && m.line === 2.5);
  const pOver = tot ? fairProbs(tot.odds).OVER : undefined;

  let best = { lh: 1.4, la: 1.1, err: Infinity };
  for (let lh = 0.2; lh <= 4.01; lh += 0.05) {
    for (let la = 0.2; la <= 4.01; la += 0.05) {
      const f = footballProbs(lh, la);
      const err = (f.pH - p.HOME) ** 2 + (f.pA - p.AWAY) ** 2 + (pOver != null ? (f.pOver - pOver) ** 2 : 0);
      if (err < best.err) best = { lh, la, err };
    }
  }
  const model = footballMarketsFromLambda(best.lh, best.la);
  const dc: ProviderMarket = {
    type: 'DOUBLE_CHANCE',
    odds: toOdds({ '1X': p.HOME + p.DRAW, '12': p.HOME + p.AWAY, X2: p.DRAW + p.AWAY }),
  };
  return [
    ...real,
    dc,
    ...model.filter((m) => m.type !== 'DOUBLE_CHANCE' && !real.some((r) => r.type === m.type)),
  ];
}

// кіберспорт

/** імовірність виграти одну карту, обмежена 20..80 %, бо модель не має бути впевненішою за ринок */
export function esportMapProb(home: string, away: string, ratings?: Ratings) {
  return Math.min(0.8, Math.max(0.2, eloWin(rating(home, ratings), rating(away, ratings))));
}

const binom = (n: number, k: number) => {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
};

/**
 * імовірності серії best-of-n, якщо p це шанс виграти карту:
 * winByLosses[k]: господарі виграють, програвши k карт (k < need)
 */
function series(p: number, bestOf: number) {
  const need = Math.ceil(bestOf / 2);
  const q = 1 - p;
  const homeBy = Array.from({ length: need }, (_, k) => binom(need - 1 + k, k) * p ** need * q ** k);
  const awayBy = Array.from({ length: need }, (_, k) => binom(need - 1 + k, k) * q ** need * p ** k);
  return { need, homeBy, awayBy };
}

/**
 * ринки кіберспортивного матчу: шанс на карту з рейтингу Elo,
 * серія рахується біноміально для best-of, плюс тотал карт
 */
export function esportMarkets(home: string, away: string, bestOf: number, ratings?: Ratings): ProviderMarket[] {
  const p = esportMapProb(home, away, ratings);
  if (bestOf <= 1) return [{ type: 'MATCH_WINNER', odds: toOdds({ HOME: p, AWAY: 1 - p }) }];
  // парна кількість карт (BO2) дає можливу нічию, рахуємо як BO3 і без фори/тоталу
  if (bestOf % 2 === 0) {
    const s = series(p, bestOf + 1);
    const win = s.homeBy.reduce((a, b) => a + b, 0);
    return [{ type: 'MATCH_WINNER', odds: toOdds({ HOME: win, AWAY: 1 - win }) }];
  }
  const { need, homeBy, awayBy } = series(p, bestOf);
  const win = homeBy.reduce((a, b) => a + b, 0);
  // фора −1,5 карти: господарі виграють з перевагою щонайменше 2 карти (програвши ≤ need−2)
  const hcp = homeBy.slice(0, need - 1).reduce((a, b) => a + b, 0);
  // тотал карт: більше (2·need − 1,5) означає, що серія дійде до останньої карти (BO3: 2,5; BO5: 4,5)
  const line = 2 * need - 1.5;
  const overLineProb = homeBy[need - 1] + awayBy[need - 1];
  return [
    { type: 'MATCH_WINNER', odds: toOdds({ HOME: win, AWAY: 1 - win }) },
    { type: 'HANDICAP', line: -1.5, odds: toOdds({ HOME: hcp, AWAY: 1 - hcp }) },
    { type: 'TOTAL', line, odds: toOdds({ OVER: overLineProb, UNDER: 1 - overLineProb }) },
  ];
}

/** повний набір ринків моделі для події */
export function modelMarkets(e: Pick<ProviderEvent, 'sport' | 'home' | 'away' | 'bestOf'>, ratings?: Ratings): ProviderMarket[] {
  return e.sport === 'football'
    ? footballMarkets(e.home, e.away, ratings)
    : esportMarkets(e.home, e.away, e.bestOf ?? 3, ratings);
}
