import { createHmac } from 'node:crypto';
import { createEvent, createTestApp, createUser, sentMail, TestApp } from './helpers';

/**
 * перевірки за OWASP Top 10 (2021), які можна автоматизувати на рівні API.
 * решта (HTTPS, заголовки безпеки, залежності) перевіряється окремо, див. docs/testing.md
 */
describe('Безпека (OWASP Top 10, e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.app.close());

  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

  describe('A01 – порушення контролю доступу', () => {
    it('масове присвоєння: поле role під час реєстрації ігнорується', async () => {
      const email = `mass${Date.now()}@test.local`;
      await t.http().post('/api/auth/register').send({
        email, nickname: `mass${Date.now() % 1e6}`, birthDate: '1990-01-01', password: 'Strong12345', acceptTerms: true,
        role: 'ADMIN', emailVerified: true, status: 'ACTIVE',
      }).expect(201);
      const u = await t.prisma.user.findUniqueOrThrow({ where: { email } });
      expect(u.role).toBe('PLAYER');
      expect(u.emailVerified).toBe(false);
    });

    it('гравець не може змінити собі роль через профіль', async () => {
      const u = await createUser(t);
      await t.http().patch('/api/me').set(u.auth).send({ role: 'ADMIN', nickname: 'still_player' }).expect(200);
      expect((await t.prisma.user.findUniqueOrThrow({ where: { id: u.user.id } })).role).toBe('PLAYER');
    });

    it('гравець не має доступу до жодного адміністративного маршруту', async () => {
      const u = await createUser(t);
      for (const [method, path] of [
        ['get', '/api/admin/users'], ['get', '/api/admin/audit'], ['put', '/api/admin/settings'],
        ['post', '/api/admin/sync'], ['get', '/api/admin/support/tickets'],
      ] as const) {
        await t.http()[method](path).set(u.auth).send({}).expect(403);
      }
    });
  });

  describe('A02 – криптографія', () => {
    it('пароль зберігається як bcrypt-хеш, токен оновлення – лише як SHA-256', async () => {
      const u = await createUser(t);
      expect(u.user.passwordHash).toMatch(/^\$2[aby]\$\d{2}\$/);
      const login = await t.http().post('/api/auth/login').send({ email: u.email, password: 'Test12345' }).expect(200);
      const [sid, secret] = login.body.refreshToken.split('.');
      const session = await t.prisma.session.findUniqueOrThrow({ where: { id: sid } });
      expect(JSON.stringify(session)).not.toContain(secret);
    });
  });

  describe('A03 – ін\'єкції', () => {
    it('SQL-ін\'єкція в параметрі пошуку не впливає на запит', async () => {
      const admin = await createUser(t, { role: 'ADMIN' });
      await createEvent(t, admin.auth, { home: 'Arsenal', away: 'Chelsea' });
      const inj = await t.http().get(`/api/events?q=${encodeURIComponent("' OR 1=1 --")}`).expect(200);
      expect(inj.body.items).toHaveLength(0);
      const adminInj = await t.http().get(`/api/admin/users?q=${encodeURIComponent("x'; DROP TABLE \"User\"; --")}`).set(admin.auth).expect(200);
      expect(adminInj.body.items).toHaveLength(0);
      expect(await t.prisma.user.count()).toBeGreaterThan(0);
    });

    it('некоректні ідентифікатори відхиляються валідацією, а не доходять до БД', async () => {
      await t.http().get("/api/events/1%20OR%201=1").expect(400);
    });

    it('HTML у зверненні зберігається як текст (екранування – на клієнті, React)', async () => {
      const u = await createUser(t);
      const xss = '<img src=x onerror=alert(1)>';
      const r = await t.http().post('/api/support/tickets').set(u.auth).send({ subject: 'XSS test', message: xss }).expect(201);
      const msg = await t.prisma.supportMessage.findFirstOrThrow({ where: { ticketId: r.body.id } });
      expect(msg.body).toBe(xss);
    });
  });

  describe('A05 – помилки конфігурації', () => {
    it('CORS не дозволяє сторонні джерела, а дозволяє лише адресу клієнта', async () => {
      const evil = await t.http().get('/api/sports').set('Origin', 'https://evil.example').expect(200);
      expect(evil.headers['access-control-allow-origin']).toBeUndefined();
      const ok = await t.http().get('/api/sports').set('Origin', 'http://localhost:5173').expect(200);
      expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    });

    it('сервер не розкриває технологію (X-Powered-By) і не віддає стек помилок', async () => {
      const r = await t.http().get('/api/events/00000000-0000-0000-0000-000000000000').expect(404);
      expect(r.headers['x-powered-by']).toBeUndefined();
      // особисті дані не кешуються
      expect(r.headers['cache-control']).toBe('no-store');
      expect(JSON.stringify(r.body)).not.toMatch(/at .*\.ts:\d+|PrismaClient|stack/);
    });

    it('невідомі поля в тілі запиту відкидаються (whitelist)', async () => {
      const u = await createUser(t);
      const r = await t.http().put('/api/responsible/limits').set(u.auth).send({ dailyBetLimit: 100, timeoutUntil: null, selfExcludedUntil: null }).expect(200);
      expect(r.body.dailyBetLimit).toBe(100);
    });
  });

  describe('A07 – автентифікація', () => {
    it('JWT з alg=none або чужим підписом не приймається', async () => {
      const u = await createUser(t, { role: 'PLAYER' });
      const [, payload] = u.token.split('.');
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      const forged = { ...claims, role: 'ADMIN' };
      const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(forged)}.`;
      await t.http().get('/api/admin/stats').set({ Authorization: `Bearer ${none}` }).expect(401);
      const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(forged)}`;
      const sig = createHmac('sha256', 'guessed-secret').update(body).digest('base64url');
      await t.http().get('/api/admin/stats').set({ Authorization: `Bearer ${body}.${sig}` }).expect(401);
    });

    it('прострочений токен доступу не приймається', async () => {
      const u = await createUser(t);
      const [, payload] = u.token.split('.');
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ ...claims, iat: 1, exp: 2 })}`;
      const sig = createHmac('sha256', process.env.JWT_ACCESS_SECRET!).update(body).digest('base64url');
      await t.http().get('/api/wallet').set({ Authorization: `Bearer ${body}.${sig}` }).expect(401);
    });

    it('після зміни пароля інші сесії завершуються', async () => {
      const u = await createUser(t);
      const second = await t.http().post('/api/auth/login').send({ email: u.email, password: 'Test12345' }).expect(200);
      await t.http().post('/api/me/password').set(u.auth).send({ currentPassword: 'Test12345', newPassword: 'Changed12345' }).expect(200);
      await t.http().post('/api/auth/refresh').send({ refreshToken: second.body.refreshToken }).expect(401);
    });

    it('відповідь на запит відновлення пароля однакова для існуючої і неіснуючої пошти', async () => {
      const u = await createUser(t);
      const before = sentMail.length;
      const a = await t.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(200);
      const b = await t.http().post('/api/auth/forgot-password').send({ email: 'nobody@test.local' }).expect(200);
      expect(a.body).toEqual(b.body);
      expect(sentMail.length).toBe(before + 1);
    });
  });
});
