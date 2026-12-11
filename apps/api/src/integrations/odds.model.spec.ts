import { computeElo, esportMapProb, esportMarkets, footballFromOdds, footballMarkets, footballProbs, modelMarkets, rating } from './odds.model';
import { ProviderMarket } from './provider.types';

const fair = (odds: Record<string, number>) => {
  const inv = Object.values(odds).map((k) => 1 / k);
  const s = inv.reduce((a, b) => a + b, 0);
  return inv.map((x) => x / s);
};
const market = (ms: ProviderMarket[], type: string) => ms.find((m) => m.type === type)!;

describe('рейтинги Elo', () => {
  const day = (d: number) => new Date(Date.UTC(2026, 0, d));

  it('невідома команда отримує нейтральний рейтинг 1500, відома – стартовий', () => {
    expect(rating('Невідома команда')).toBe(1500);
    expect(rating('Vitality')).toBeGreaterThan(1700);
    expect(rating('X', { X: 1620 })).toBe(1620);
  });

  it('переможець набирає рейтинг, переможений втрачає; сума зберігається', () => {
    const matches = Array.from({ length: 20 }, (_, i) => ({ home: 'A', away: 'B', scoreHome: 2, scoreAway: 0, at: day(i + 1) }));
    const r = computeElo(matches);
    expect(r.A).toBeGreaterThan(1500);
    expect(r.B).toBeLessThan(1500);
    expect(r.A + r.B).toBeCloseTo(3000, -1);
  });

  it('рейтинг команди з малою кількістю матчів наближається до стартового', () => {
    const one = computeElo([{ home: 'A', away: 'B', scoreHome: 2, scoreAway: 0, at: day(1) }]);
    const many = computeElo(Array.from({ length: 15 }, (_, i) => ({ home: 'A', away: 'B', scoreHome: 2, scoreAway: 0, at: day(i + 1) })));
    expect(one.A - 1500).toBeLessThan(10);
    expect(many.A - 1500).toBeGreaterThan(50);
  });

  it('матчі обробляються в хронологічному порядку незалежно від порядку в масиві', () => {
    const m = [
      { home: 'A', away: 'B', scoreHome: 2, scoreAway: 1, at: day(2) },
      { home: 'B', away: 'A', scoreHome: 2, scoreAway: 0, at: day(1) },
    ];
    expect(computeElo(m)).toEqual(computeElo([...m].reverse()));
  });

  it('матч без зіграних карт ігнорується', () => {
    expect(computeElo([{ home: 'A', away: 'B', scoreHome: 0, scoreAway: 0, at: day(1) }])).toEqual({});
  });
});

describe('модель кіберспорту', () => {
  it('імовірність карти обмежена 20–80 %', () => {
    const r = { Strong: 2500, Weak: 1000 };
    expect(esportMapProb('Strong', 'Weak', r)).toBe(0.8);
    expect(esportMapProb('Weak', 'Strong', r)).toBe(0.2);
  });

  it('BO1 – лише ринок переможця', () => {
    const m = esportMarkets('A', 'B', 1);
    expect(m.map((x) => x.type)).toEqual(['MATCH_WINNER']);
  });

  it('BO3 рівних команд: переможець 50/50, тотал 2,5 карти 50/50, фора −1,5 = 25 %', () => {
    const m = esportMarkets('A', 'B', 3);
    expect(fair(market(m, 'MATCH_WINNER').odds)[0]).toBeCloseTo(0.5, 2);
    expect(market(m, 'TOTAL').line).toBe(2.5);
    expect(fair(market(m, 'TOTAL').odds)[0]).toBeCloseTo(0.5, 2);
    expect(fair(market(m, 'HANDICAP').odds)[0]).toBeCloseTo(0.25 / (0.25 + 0.75), 2);
  });

  it('BO5 – лінія тоталу 4,5 карти', () => {
    expect(market(esportMarkets('A', 'B', 5), 'TOTAL').line).toBe(4.5);
  });

  it('BO2 (можлива нічия) – лише ринок переможця', () => {
    expect(esportMarkets('A', 'B', 2).map((x) => x.type)).toEqual(['MATCH_WINNER']);
  });

  it('сильніша команда – фаворит серії, і серія підсилює перевагу на карті', () => {
    const r = { A: 1700, B: 1500 };
    const pMap = esportMapProb('A', 'B', r);
    const pSeries = fair(market(esportMarkets('A', 'B', 3, r), 'MATCH_WINNER').odds)[0];
    expect(pSeries).toBeGreaterThan(pMap);
  });
});

describe('модель футболу (Пуассон)', () => {
  it('імовірності 1X2 дають у сумі одиницю', () => {
    const p = footballProbs(1.5, 1.1);
    expect(p.pH + p.pD + p.pA).toBeCloseTo(1, 10);
    expect(p.pH).toBeGreaterThan(p.pA);
  });

  it('господарі мають перевагу власного поля при рівних рейтингах', () => {
    const m = footballMarkets('X', 'Y');
    const [h, , a] = fair(market(m, 'MATCH_RESULT').odds);
    expect(h).toBeGreaterThan(a);
    expect(m.map((x) => x.type)).toEqual(['MATCH_RESULT', 'DOUBLE_CHANCE', 'TOTAL', 'HANDICAP']);
  });

  it('з реальних коефіцієнтів виводить узгоджені подвійний шанс і фору', () => {
    const real: ProviderMarket[] = [
      { type: 'MATCH_RESULT', odds: { HOME: 2.1, DRAW: 3.4, AWAY: 3.5 } },
      { type: 'TOTAL', line: 2.5, odds: { OVER: 1.9, UNDER: 1.9 } },
    ];
    const m = footballFromOdds(real);
    expect(m.map((x) => x.type).sort()).toEqual(['DOUBLE_CHANCE', 'HANDICAP', 'MATCH_RESULT', 'TOTAL']);
    // ринки джерела не змінюються
    expect(market(m, 'MATCH_RESULT').odds).toEqual(real[0].odds);
    // подвійний шанс 1X ≈ P(1) + P(X)
    const [pH, pD] = fair(real[0].odds);
    expect(1 / market(m, 'DOUBLE_CHANCE').odds['1X']).toBeCloseTo((pH + pD) * 1.05, 2);
    // фора −1,5 господарів менш імовірна, ніж просто перемога
    expect(market(m, 'HANDICAP').odds.HOME).toBeGreaterThan(real[0].odds.HOME);
  });

  it('без ринку 1X2 повертає ринки джерела без змін', () => {
    const real: ProviderMarket[] = [{ type: 'TOTAL', line: 2.5, odds: { OVER: 1.8, UNDER: 2 } }];
    expect(footballFromOdds(real)).toBe(real);
  });

  it('тотал моделі виводиться, якщо в джерелі його немає', () => {
    const m = footballFromOdds([{ type: 'MATCH_RESULT', odds: { HOME: 1.5, DRAW: 4, AWAY: 6 } }]);
    expect(market(m, 'TOTAL')).toBeDefined();
  });

  it('modelMarkets обирає модель за дисципліною', () => {
    expect(modelMarkets({ sport: 'football', home: 'A', away: 'B' })).toHaveLength(4);
    expect(modelMarkets({ sport: 'cs2', home: 'A', away: 'B', bestOf: 3 })).toHaveLength(3);
    expect(modelMarkets({ sport: 'dota2', home: 'A', away: 'B' })).toHaveLength(3);
  });
});
