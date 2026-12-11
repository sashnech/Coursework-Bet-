import { computeOdds, MIN_ODDS, PricingParams, probsFromOdds } from './pricing.algorithm';

/** дефолтні параметри з налаштувань платформи */
const P: PricingParams = { margin: 0.06, alpha: 0.25, maxShift: 0.1, volumeThreshold: 10_000 };
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const impliedSum = (odds: number[]) => sum(odds.map((k) => 1 / k));

describe('probsFromOdds – видалення маржі джерела', () => {
  it('нормує обернені коефіцієнти до одиниці', () => {
    const p = probsFromOdds([1.88, 1.92]);
    expect(sum(p)).toBeCloseTo(1, 10);
    expect(p[0]).toBeCloseTo(0.5053, 4);
    expect(p[1]).toBeCloseTo(0.4947, 4);
  });

  it('для ринку з двома виграшними виходами (подвійний шанс) сума дорівнює 2', () => {
    const p = probsFromOdds([1.3, 1.25, 1.8], 2);
    expect(sum(p)).toBeCloseTo(2, 10);
  });
});

describe('computeOdds – алгоритм коефіцієнтів', () => {
  const base = probsFromOdds([1.88, 1.92]);

  it('без ставок лише накладає маржу платформи (приклад з документації: 1,87 / 1,91)', () => {
    const k = computeOdds(base, [0, 0], 1, P);
    expect(k).toEqual([1.87, 1.91]);
  });

  it('сума імовірностей коефіцієнтів дорівнює 1 + маржа (з точністю округлення)', () => {
    const k = computeOdds(probsFromOdds([2.1, 3.4, 3.6]), [0, 0, 0], 1, P);
    expect(impliedSum(k)).toBeCloseTo(1.06, 2);
  });

  it('знижує коефіцієнт виходу, на який ставлять більше (приклад: 1,74 / 2,06)', () => {
    const k = computeOdds(base, [8_000, 2_000], 1, P);
    expect(k).toEqual([1.74, 2.06]);
    // маржа після зсуву зберігається
    expect(impliedSum(k)).toBeCloseTo(1.06, 2);
  });

  it('малий обсяг ставок дає пропорційно меншу реакцію (вага w = ΣV / V₀)', () => {
    const small = computeOdds(base, [800, 200], 1, P); // 10 % порогу
    const full = computeOdds(base, [8_000, 2_000], 1, P);
    const none = computeOdds(base, [0, 0], 1, P);
    expect(small[0]).toBeLessThanOrEqual(none[0]);
    expect(small[0]).toBeGreaterThan(full[0]);
  });

  it('зсув імовірності обмежений maxShift навіть за повністю одностороннього обсягу', () => {
    const k = computeOdds([0.5, 0.5], [1_000_000, 0], 1, { ...P, alpha: 10 });
    // q = 0,5; зсув не більше ±10 % → p₁ = 0,55/1,0 · 1,06
    expect(k[0]).toBeCloseTo(1 / (0.55 * 1.06), 1);
    expect(k[1]).toBeCloseTo(1 / (0.45 * 1.06), 1);
  });

  it('volumeThreshold = 0 – реакція на будь-який обсяг з повною вагою', () => {
    const k = computeOdds([0.5, 0.5], [3, 1], 1, { ...P, volumeThreshold: 0 });
    expect(k[0]).toBeLessThan(k[1]);
  });

  it('для подвійного шансу (S = 2) враховує двох переможців', () => {
    const p = probsFromOdds([1.3, 1.25, 1.8], 2);
    const k = computeOdds(p, [0, 0, 0], 2, P);
    expect(impliedSum(k)).toBeCloseTo(2 * 1.06, 1);
  });

  it('коефіцієнт не буває меншим за мінімальний', () => {
    const k = computeOdds([0.999, 0.001], [0, 0], 1, P);
    expect(k[0]).toBe(MIN_ODDS);
    expect(k[1]).toBeGreaterThan(100);
  });

  it('вироджені вхідні дані: порожній ринок і нульові імовірності', () => {
    expect(computeOdds([], [], 1, P)).toEqual([]);
    expect(computeOdds([0, 0], [10, 10], 1, P)).toEqual([MIN_ODDS, MIN_ODDS]);
  });
});
