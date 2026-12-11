import { Prisma } from '@prisma/client';
import { evaluateBet, resolveOutcome } from './settlement.service';

const D = (v: number) => new Prisma.Decimal(v);

describe('resolveOutcome – результат виходу за рахунком', () => {
  it.each([
    // [ринок, лінія, вихід, господарі, гості, очікуваний результат]
    ['MATCH_RESULT', null, 'HOME', 2, 1, 'WIN'],
    ['MATCH_RESULT', null, 'DRAW', 2, 1, 'LOSE'],
    ['MATCH_RESULT', null, 'DRAW', 1, 1, 'WIN'],
    ['MATCH_RESULT', null, 'AWAY', 0, 3, 'WIN'],
    ['MATCH_WINNER', null, 'HOME', 2, 0, 'WIN'],
    ['MATCH_WINNER', null, 'AWAY', 2, 1, 'LOSE'],
    ['MATCH_WINNER', null, 'HOME', 1, 1, 'VOID'], // нічия в кіберспорті, повернення
    ['DOUBLE_CHANCE', null, '1X', 1, 1, 'WIN'],
    ['DOUBLE_CHANCE', null, '1X', 0, 1, 'LOSE'],
    ['DOUBLE_CHANCE', null, 'X2', 0, 0, 'WIN'],
    ['DOUBLE_CHANCE', null, '12', 0, 0, 'LOSE'],
    ['DOUBLE_CHANCE', null, '12', 3, 2, 'WIN'],
    ['TOTAL', 2.5, 'OVER', 2, 1, 'WIN'],
    ['TOTAL', 2.5, 'UNDER', 2, 1, 'LOSE'],
    ['TOTAL', 2.5, 'UNDER', 1, 0, 'WIN'],
    ['TOTAL', 3, 'OVER', 2, 1, 'VOID'], // ціла лінія й точне попадання, повернення
    ['TOTAL', null, 'OVER', 2, 1, 'VOID'],
    ['HANDICAP', -1.5, 'HOME', 2, 0, 'WIN'], // кіберспорт 2:0, фора −1,5 зайшла
    ['HANDICAP', -1.5, 'HOME', 2, 1, 'LOSE'],
    ['HANDICAP', -1.5, 'AWAY', 2, 1, 'WIN'],
    ['HANDICAP', -1, 'HOME', 2, 1, 'VOID'],
    ['HANDICAP', null, 'HOME', 2, 1, 'VOID'],
  ] as const)('%s %s %s при %i:%i → %s', (type, line, code, h, a, expected) => {
    expect(resolveOutcome(type, line, code, h, a)).toBe(expected);
  });
});

describe('evaluateBet – розрахунок ставки', () => {
  it('ординар: виграш = сума × коефіцієнт', () => {
    expect(evaluateBet(D(100), [{ odds: D(1.87), result: 'WIN' }])).toEqual({ status: 'WON', payout: D(187) });
  });

  it('ординар: програш – виплата 0', () => {
    const r = evaluateBet(D(100), [{ odds: D(1.87), result: 'LOSE' }]);
    expect(r?.status).toBe('LOST');
    expect(r?.payout.toNumber()).toBe(0);
  });

  it('ординар: повернення – повертається сума ставки', () => {
    expect(evaluateBet(D(55.5), [{ odds: D(2), result: 'VOID' }])).toEqual({ status: 'REFUNDED', payout: D(55.5) });
  });

  it('експрес чекає, поки визначаться всі виходи', () => {
    expect(evaluateBet(D(10), [{ odds: D(2), result: 'WIN' }, { odds: D(3), result: 'PENDING' }])).toBeNull();
  });

  it('експрес програє одразу, щойно програв будь-який вихід (навіть якщо інші ще не визначені)', () => {
    expect(evaluateBet(D(10), [{ odds: D(2), result: 'PENDING' }, { odds: D(3), result: 'LOSE' }])?.status).toBe('LOST');
  });

  it('експрес: виграш = сума × загальний коефіцієнт (добуток, округлений до сотих, як під час ставки)', () => {
    const r = evaluateBet(D(10), [
      { odds: D(1.29), result: 'WIN' },
      { odds: D(1.4), result: 'WIN' },
      { odds: D(1.61), result: 'WIN' },
    ]);
    expect(r).toEqual({ status: 'WON', payout: D(29.1) }); // 2,90766 → 2,91; 10 · 2,91
  });

  it('експрес: повернений вихід рахується з коефіцієнтом 1', () => {
    const r = evaluateBet(D(10), [{ odds: D(2), result: 'WIN' }, { odds: D(3), result: 'VOID' }]);
    expect(r).toEqual({ status: 'WON', payout: D(20) });
  });

  it('експрес: усі виходи повернені – повернення суми', () => {
    const r = evaluateBet(D(10), [{ odds: D(2), result: 'VOID' }, { odds: D(3), result: 'VOID' }]);
    expect(r).toEqual({ status: 'REFUNDED', payout: D(10) });
  });
});
