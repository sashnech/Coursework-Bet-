/**
 * алгоритм коефіцієнтів (чиста функція, без БД).
 *
 * вхід для ринку з n виходами:
 *   p⁰ᵢ: базові імовірності (із джерела без його маржі або задані вручну)
 *   Vᵢ:  обсяг ставок на кожен вихід
 *   S:   скільки виходів виграє за одного результату (1 зазвичай, 2 для подвійного шансу)
 *   m:   маржа платформи; α, Δ, V₀ це параметри перерахунку
 *
 * кроки:
 *   1) qᵢ = p⁰ᵢ / Σp⁰ · S                    нормалізовані "чесні" імовірності
 *   2) vᵢ = Vᵢ / ΣV,  w = min(1, ΣV / V₀)     частка обсягу на виході й вага (мало ставок, слабка реакція)
 *   3) dᵢ = clamp(α · w · (vᵢ − qᵢ/S), −Δ, Δ)  відносний зсув: куди ставлять більше,
 *      ніж "очікується", там імовірність росте, а коефіцієнт падає
 *   4) p̃ᵢ = qᵢ · (1 + dᵢ),  pᵢ = p̃ᵢ / Σp̃ · S · (1 + m)  знову нормалізуємо й додаємо маржу
 *   5) kᵢ = max(1,01; round(1 / pᵢ, 0,01))
 *
 * приклад (S = 1, m = 6 %): джерело дало 1,88 / 1,92 → q = 0,505 / 0,495, без ставок k = 1,87 / 1,91.
 * якщо 80 % обсягу (≥ V₀) на першому виході: d₁ = 0,25·(0,8 − 0,505) ≈ +0,074, d₂ ≈ −0,074
 * → k ≈ 1,74 / 2,06: "популярний" вихід дешевшає, протилежний дорожчає
 */
export interface PricingParams {
  margin: number;
  alpha: number;
  maxShift: number;
  volumeThreshold: number;
}

export const MIN_ODDS = 1.01;

const round2 = (x: number) => Math.round(x * 100) / 100;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * рахує коефіцієнти ринку: базові ймовірності зсуваються за обсягом ставок на кожен вихід
 * (щоб ризик не перекошувало в один бік), потім додається маржа
 * @param baseProb базові ймовірності результатів
 * @param volume сума ставок на кожен результат
 * @param winners кількість результатів, що виграють (1 для звичайного ринку)
 * @param p параметри: маржа, чутливість до обсягу, максимальний зсув, поріг обсягу
 */
export function computeOdds(
  baseProb: number[],
  volume: number[],
  winners: number,
  p: PricingParams,
): number[] {
  const n = baseProb.length;
  const S = winners;
  const sumP0 = baseProb.reduce((a, b) => a + b, 0);
  if (n === 0 || sumP0 <= 0) return baseProb.map(() => MIN_ODDS);

  // 1) нормалізовані імовірності без маржі
  const q = baseProb.map((x) => (x / sumP0) * S);

  // 2) частки обсягу ставок і вага реакції
  const V = volume.reduce((a, b) => a + b, 0);
  const w = p.volumeThreshold > 0 ? Math.min(1, V / p.volumeThreshold) : 1;

  // 3) зсув імовірностей
  const d = q.map((qi, i) =>
    V > 0 ? clamp(p.alpha * w * (volume[i] / V - qi / S), -p.maxShift, p.maxShift) : 0,
  );

  // 4) нова нормалізація з маржею
  const pt = q.map((qi, i) => qi * (1 + d[i]));
  const sumPt = pt.reduce((a, b) => a + b, 0);
  const prob = pt.map((x) => (x / sumPt) * S * (1 + p.margin));

  // 5) коефіцієнти
  return prob.map((pi) => Math.max(MIN_ODDS, round2(1 / pi)));
}

/** базові ("чесні") імовірності з коефіцієнтів джерела, маржу знімаємо пропорційно */
export function probsFromOdds(odds: number[], winners = 1): number[] {
  const inv = odds.map((k) => 1 / k);
  const sum = inv.reduce((a, b) => a + b, 0);
  return inv.map((x) => (x / sum) * winners);
}
