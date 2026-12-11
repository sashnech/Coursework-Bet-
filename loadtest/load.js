/**
 * навантажувальний тест (k6): за ТЗ REST API має відповідати ≤ 500 мс
 * для 95 % запитів при 200 одночасних користувачах.
 *
 * сценарій схожий на реальне використання:
 *  - 70 % віртуальних користувачів гості: дисципліни, лінія з фільтрами, сторінка події, історія коефіцієнта
 *  - 30 % гравці: гаманець, історія ставок, статистика, лінія і ставка на 1 VC
 * гравців створюємо в setup() звичайним шляхом: реєстрація → лист у Mailpit → підтвердження
 *
 * запуск: див. loadtest/README.md (npm run loadtest)
 */
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'https://web';
const MAILPIT = __ENV.MAILPIT_URL || 'http://mailpit:8025';
const PLAYERS = Number(__ENV.PLAYERS || 40);
const VUS = Number(__ENV.VUS || 200);
const HOLD = __ENV.HOLD || '3m';

const betLatency = new Trend('bet_place_duration', true);

export const options = {
  insecureSkipTLSVerify: true, // самопідписаний сертифікат локального розгортання
  setupTimeout: '5m',
  scenarios: {
    guests: {
      executor: 'ramping-vus',
      exec: 'guest',
      startVUs: 0,
      stages: [
        { duration: '1m', target: Math.round(VUS * 0.7) },
        { duration: HOLD, target: Math.round(VUS * 0.7) },
        { duration: '30s', target: 0 },
      ],
    },
    players: {
      executor: 'ramping-vus',
      exec: 'player',
      startVUs: 0,
      stages: [
        { duration: '1m', target: Math.round(VUS * 0.3) },
        { duration: HOLD, target: Math.round(VUS * 0.3) },
        { duration: '30s', target: 0 },
      ],
    },
  },
  thresholds: {
    // за ТЗ 95 % запитів мають вкластись у 500 мс (запити з setup() не рахуються)
    'http_req_duration{phase:load}': ['p(95)<500'],
    'http_req_failed{phase:load}': ['rate<0.01'],
    checks: ['rate>0.99'],
  },
};

const json = { headers: { 'Content-Type': 'application/json' } };
const tag = (name) => ({ tags: { phase: 'load', name } });

/** підготовка: реєструємо й підтверджуємо гравців, беремо токени для сценарію гравця */
export function setup() {
  const stamp = Date.now();
  const tokens = [];
  for (let i = 0; i < PLAYERS; i++) {
    const email = `load${stamp}_${i}@load.test`;
    const password = 'LoadTest12345';
    const reg = http.post(`${BASE}/api/auth/register`, JSON.stringify({
      email, nickname: `ld${String(stamp).slice(-7)}${i}`, birthDate: '1990-01-01', password, acceptTerms: true,
    }), json);
    if (reg.status !== 201) throw new Error(`реєстрація ${email}: ${reg.status} ${reg.body}`);

    // лист із посиланням підтвердження беремо з Mailpit
    let token = null;
    for (let a = 0; a < 20 && !token; a++) {
      const list = http.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
      const msg = list.json('messages.0');
      if (msg) {
        const full = http.get(`${MAILPIT}/api/v1/message/${msg.ID}`).json();
        const m = /token=([A-Za-z0-9_-]+)/.exec(full.HTML || full.Text || '');
        token = m && m[1];
      }
      if (!token) sleep(0.25);
    }
    if (!token) throw new Error(`немає листа для ${email}`);
    http.post(`${BASE}/api/auth/verify-email`, JSON.stringify({ token }), json);
    const login = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email, password }), json);
    if (login.status !== 200) throw new Error(`вхід ${email}: ${login.status}`);
    tokens.push(login.json('accessToken'));
  }
  return { tokens };
}

/** список подій лінії (перша сторінка), спільний крок для гостя й гравця */
function browseLine(sport) {
  const r = http.get(`${BASE}/api/events?pageSize=50${sport ? `&sport=${sport}` : ''}`, tag('GET /events'));
  check(r, { 'лінія: 200': (x) => x.status === 200 });
  return r.status === 200 ? r.json('items') : [];
}

export function guest() {
  group('гість', () => {
    const s = http.get(`${BASE}/api/sports`, tag('GET /sports'));
    check(s, { 'дисципліни: 200': (x) => x.status === 200 });
    const sports = ['', 'football', 'cs2', 'dota2'];
    const events = browseLine(sports[Math.floor(Math.random() * sports.length)]);
    sleep(Math.random() * 2 + 1);
    if (events.length) {
      const ev = events[Math.floor(Math.random() * events.length)];
      const d = http.get(`${BASE}/api/events/${ev.id}`, tag('GET /events/:id'));
      check(d, { 'подія: 200': (x) => x.status === 200 });
      const outcome = ev.mainMarket && ev.mainMarket.outcomes[0];
      if (outcome) {
        const h = http.get(`${BASE}/api/outcomes/${outcome.id}/history`, tag('GET /outcomes/:id/history'));
        check(h, { 'історія коефіцієнта: 200': (x) => x.status === 200 });
      }
    }
    sleep(Math.random() * 3 + 2);
  });
}

export function player(data) {
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  const auth = { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  const t = (name) => ({ ...auth, tags: { phase: 'load', name } });

  group('гравець', () => {
    check(http.get(`${BASE}/api/wallet`, t('GET /wallet')), { 'гаманець: 200': (x) => x.status === 200 });
    const events = browseLine();
    sleep(Math.random() * 2 + 1);

    const open = events.filter((e) => e.status === 'SCHEDULED' && e.mainMarket && e.mainMarket.status === 'OPEN');
    if (open.length) {
      const ev = open[Math.floor(Math.random() * open.length)];
      const o = ev.mainMarket.outcomes[Math.floor(Math.random() * ev.mainMarket.outcomes.length)];
      const r = http.post(`${BASE}/api/bets`, JSON.stringify({
        type: 'SINGLE', stake: 1, acceptOddsChanges: true, selections: [{ outcomeId: o.id, odds: o.odds }],
      }), t('POST /bets'));
      betLatency.add(r.timings.duration);
      // 400 нормально, якщо подія щойно почалась або ринок на паузі
      check(r, { 'ставка: прийнята або коректно відхилена': (x) => x.status === 201 || x.status === 400 });
    }
    sleep(Math.random() * 2 + 1);
    check(http.get(`${BASE}/api/bets?page=1&pageSize=20`, t('GET /bets')), { 'історія ставок: 200': (x) => x.status === 200 });
    check(http.get(`${BASE}/api/bets/stats`, t('GET /bets/stats')), { 'статистика: 200': (x) => x.status === 200 });
    sleep(Math.random() * 3 + 2);
  });
}

/** підсумок: у консоль і в loadtest/results (JSON для аналізу, текст для звіту) */
export function handleSummary(data) {
  const m = data.metrics;
  const v = (name, key) => (m[name] && m[name].values[key] != null ? m[name].values[key] : NaN);
  const loadDur = 'http_req_duration{phase:load}';
  const lines = [
    `Навантажувальний тест Bet – ${new Date().toISOString()}`,
    `Віртуальних користувачів (макс.): ${v('vus_max', 'max')}`,
    `Запитів: ${v('http_reqs', 'count')} (${v('http_reqs', 'rate').toFixed(1)} за секунду)`,
    `Час відповіді (навантаження): середній ${v(loadDur, 'avg').toFixed(1)} мс, медіана ${v(loadDur, 'med').toFixed(1)} мс, ` +
      `p(90) ${v(loadDur, 'p(90)').toFixed(1)} мс, p(95) ${v(loadDur, 'p(95)').toFixed(1)} мс, макс. ${v(loadDur, 'max').toFixed(1)} мс`,
    `Розміщення ставки: p(95) ${v('bet_place_duration', 'p(95)').toFixed(1)} мс`,
    `Частка помилок HTTP: ${(v('http_req_failed{phase:load}', 'rate') * 100).toFixed(2)} %`,
    `Успішних перевірок: ${(v('checks', 'rate') * 100).toFixed(2)} %`,
    `Порогові умови: ${Object.entries(data.metrics).filter(([, x]) => x.thresholds)
      .map(([k, x]) => `${k} ${Object.values(x.thresholds).every((t) => t.ok) ? 'виконано' : 'НЕ виконано'}`).join('; ')}`,
  ];
  return {
    stdout: lines.join('\n') + '\n',
    '/results/summary.json': JSON.stringify(data, null, 2),
    '/results/summary.txt': lines.join('\n') + '\n',
  };
}
