import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma, Role } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { PrismaService } from '../src/common/prisma.service';
import { MailService } from '../src/mail/mail.service';
import { hashPassword } from '../src/common/password';

/** перехоплені листи замість SMTP, звідси тести беруть токени підтвердження й відновлення */
export const sentMail: { to: string; template: { kind: string; link?: string } }[] = [];

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  http: () => ReturnType<typeof request>;
}

/** піднімає застосунок з тією ж конфігурацією, що й main.ts, але з фейковою поштою */
export async function createTestApp(): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useValue({
      send: async (to: string, _lang: string, template: { kind: string; link?: string }) => {
        sentMail.push({ to, template });
      },
    })
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  await resetDb(prisma);
  return { app, prisma, http: () => request(app.getHttpServer()) };
}

/** чистить усі таблиці (крім журналу міграцій) і заливає базові довідники */
export async function resetDb(prisma: PrismaService) {
  // захист: очищення дозволене лише в тестовій БД
  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  if (db !== 'bet_test') throw new Error(`resetDb: очікувалась БД bet_test, а не ${db}`);
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
  await prisma.sport.createMany({
    data: [
      { code: 'football', name: 'Футбол', isEsport: false, sortOrder: 0 },
      { code: 'cs2', name: 'Counter-Strike 2', isEsport: true, sortOrder: 1 },
      { code: 'dota2', name: 'Dota 2', isEsport: true, sortOrder: 2 },
    ],
  });
}

let seq = 0;
export const PASSWORD = 'Test12345';

/** створює підтвердженого користувача з балансом і повертає його токен */
export async function createUser(t: TestApp, opts: { role?: Role; balance?: number } = {}) {
  seq++;
  const email = `user${seq}_${Date.now()}@test.local`;
  const user = await t.prisma.user.create({
    data: {
      email,
      nickname: `user${seq}_${Math.floor(Math.random() * 1e6)}`,
      birthDate: new Date('1995-05-05'),
      passwordHash: await hashPassword(PASSWORD),
      role: opts.role ?? 'PLAYER',
      emailVerified: true,
      wallet: { create: { balance: opts.balance ?? 1000 } },
      limits: { create: {} },
    },
  });
  const token = await login(t, email);
  return { user, email, token, auth: { Authorization: `Bearer ${token}` } };
}

export async function login(t: TestApp, email: string, password = PASSWORD) {
  const r = await t.http().post('/api/auth/login').send({ email, password }).expect(200);
  return r.body.accessToken as string;
}

export interface CreatedEvent {
  id: string;
  /** outcomeId і поточний коефіцієнт за кодом виходу основного ринку */
  main: Record<string, { id: string; odds: number }>;
  marketId: string;
}

/** створює подію через адмінський API і повертає виходи основного ринку */
export async function createEvent(
  t: TestApp,
  adminAuth: Record<string, string>,
  opts: { sport?: 'football' | 'cs2'; startsInMin?: number; home?: string; away?: string; total?: boolean } = {},
): Promise<CreatedEvent> {
  const sport = await t.prisma.sport.findUniqueOrThrow({ where: { code: opts.sport ?? 'football' } });
  const football = sport.code === 'football';
  const r = await t
    .http()
    .post('/api/admin/events')
    .set(adminAuth)
    .send({
      sportId: sport.id,
      tournamentName: 'Тестовий турнір',
      home: opts.home ?? `Home ${++seq}`,
      away: opts.away ?? `Away ${seq}`,
      startsAt: new Date(Date.now() + (opts.startsInMin ?? 120) * 60_000).toISOString(),
      homeOdds: 2.0,
      drawOdds: football ? 3.4 : undefined,
      awayOdds: football ? 3.8 : 1.8,
      bestOf: football ? undefined : 3,
      total: opts.total ? { line: 2.5, over: 1.9, under: 1.9 } : undefined,
    })
    .expect(201);
  const market = await t.prisma.market.findFirstOrThrow({
    where: { eventId: r.body.id, type: { in: ['MATCH_RESULT', 'MATCH_WINNER'] } },
    include: { outcomes: true },
  });
  return {
    id: r.body.id,
    marketId: market.id,
    main: Object.fromEntries(market.outcomes.map((o) => [o.code, { id: o.id, odds: Number(o.odds) }])),
  };
}

/** імітує старт події, переносячи час початку в минуле */
export async function startEvent(t: TestApp, eventId: string) {
  await t.prisma.event.update({ where: { id: eventId }, data: { startsAt: new Date(Date.now() - 60_000) } });
}

export const balanceOf = async (t: TestApp, userId: string) =>
  Number((await t.prisma.wallet.findUniqueOrThrow({ where: { userId } })).balance);

/** чекає, поки відпрацюють асинхронні обробники (перерахунок коефіцієнтів після ставки) */
export const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

export const dec = (v: Prisma.Decimal | null) => (v == null ? null : Number(v));
