/**
 * env для e2e-тестів (виконується до імпорту застосунку).
 * тести працюють з окремою БД bet_test, без зовнішніх API і фонової синхронізації.
 * ці значення важливіші за apps/api/.env (dotenv не перезаписує наявні змінні)
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://bet:bet@localhost:5433/bet_test?schema=public';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_ACCESS_SECRET: 'test-access-secret-0123456789',
  JWT_ACCESS_TTL: '900',
  JWT_REFRESH_TTL: '604800',
  WEB_URL: 'http://localhost:5173',
  SYNC_DISABLED: 'true',
  THROTTLE_LIMIT: '100000',
  API_FOOTBALL_KEY: '',
  PANDASCORE_KEY: '',
  THE_ODDS_API_KEY: '',
});
