import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';

/**
 * готуємо тестову БД перед e2e:
 *  1) створюємо bet_test, якщо її нема (основну bet не чіпаємо)
 *  2) накочуємо міграції (prisma migrate deploy лише додає відсутні, нічого не видаляє)
 * дані між наборами чистить resetDb у test/helpers.ts, теж лише в bet_test
 */
export default async function globalSetup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://bet:bet@localhost:5433/bet_test?schema=public';
  const dbName = new URL(url).pathname.slice(1);
  if (dbName !== 'bet_test') throw new Error(`Тести можна запускати лише на БД bet_test, а не на ${dbName}`);

  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const admin = new PrismaClient({ datasourceUrl: adminUrl.toString() });
  try {
    const exists = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${dbName}`;
    if (!exists.length) await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.$disconnect();
  }

  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    stdio: 'pipe',
  });
}
