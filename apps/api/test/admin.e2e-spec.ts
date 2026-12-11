import { createEvent, createTestApp, createUser, startEvent, TestApp } from './helpers';

/** адмінка (події, коефіцієнти, користувачі, налаштування, аудит), лінія й підтримка */
describe('Адміністрування, лінія, підтримка (e2e)', () => {
  let t: TestApp;
  let admin: Awaited<ReturnType<typeof createUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    admin = await createUser(t, { role: 'ADMIN' });
  });
  afterAll(() => t.app.close());

  const odds = async (marketId: string) =>
    Object.fromEntries((await t.prisma.outcome.findMany({ where: { marketId } })).map((o) => [o.code, Number(o.odds)]));

  describe('події', () => {
    it('ручне створення: перевірка вхідних даних', async () => {
      const football = await t.prisma.sport.findUniqueOrThrow({ where: { code: 'football' } });
      const base = { sportId: football.id, tournamentName: 'Ліга', home: 'A', away: 'B', homeOdds: 2, awayOdds: 3 };
      const past = await t.http().post('/api/admin/events').set(admin.auth)
        .send({ ...base, drawOdds: 3, startsAt: new Date(Date.now() - 60_000).toISOString() }).expect(400);
      expect(past.body.message).toBe('START_IN_PAST');
      const noDraw = await t.http().post('/api/admin/events').set(admin.auth)
        .send({ ...base, startsAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(400);
      expect(noDraw.body.message).toBe('DRAW_ODDS_REQUIRED');
      await t.http().post('/api/admin/events').set(admin.auth)
        .send({ ...base, drawOdds: 3, homeOdds: 1, startsAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(400);
    });

    it('створена подія з\'являється в публічній лінії з маржею платформи', async () => {
      const ev = await createEvent(t, admin.auth, { home: 'Динамо Київ', away: 'Шахтар', total: true });
      const list = await t.http().get('/api/events?sport=football&q=Динамо').expect(200);
      expect(list.body.items.map((e: { id: string }) => e.id)).toContain(ev.id);
      const detail = await t.http().get(`/api/events/${ev.id}`).expect(200);
      expect(detail.body.markets.length).toBe(2);
      // сума імовірностей основного ринку = 1 + маржа 6 %
      const implied = Object.values(ev.main).reduce((a, o) => a + 1 / o.odds, 0);
      expect(implied).toBeCloseTo(1.06, 1);
      const sports = await t.http().get('/api/sports').expect(200);
      expect(sports.body.find((s: { code: string }) => s.code === 'football').events).toBeGreaterThan(0);
    });

    it('редагування, призупинення і відновлення події', async () => {
      const ev = await createEvent(t, admin.auth);
      await t.http().patch(`/api/admin/events/${ev.id}`).set(admin.auth).send({ home: 'Нова назва' }).expect(200);
      await t.http().post(`/api/admin/events/${ev.id}/suspend`).set(admin.auth).expect(200);
      expect((await t.prisma.market.findUniqueOrThrow({ where: { id: ev.marketId } })).status).toBe('SUSPENDED');
      await t.http().post(`/api/admin/events/${ev.id}/resume`).set(admin.auth).expect(200);
      expect((await t.prisma.market.findUniqueOrThrow({ where: { id: ev.marketId } })).status).toBe('OPEN');
      const e = await t.http().get(`/api/admin/events/${ev.id}`).set(admin.auth).expect(200);
      expect(e.body.home).toBe('Нова назва');
    });

    it('черга «очікують результату» містить події, що почались', async () => {
      const ev = await createEvent(t, admin.auth);
      await startEvent(t, ev.id);
      const r = await t.http().get('/api/admin/events?status=AWAITING').set(admin.auth).expect(200);
      expect(r.body.items.map((e: { id: string }) => e.id)).toContain(ev.id);
      const stats = await t.http().get('/api/admin/stats').set(admin.auth).expect(200);
      expect(stats.body.resultsToConfirm).toBeGreaterThan(0);
    });
  });

  describe('коефіцієнти і маржа', () => {
    it('ручне встановлення коефіцієнтів записується в історію', async () => {
      const ev = await createEvent(t, admin.auth);
      await t.http().put(`/api/admin/markets/${ev.marketId}/odds`).set(admin.auth).send({ odds: { [ev.main.HOME.id]: 2.5 } }).expect(200);
      expect((await odds(ev.marketId)).HOME).toBe(2.5);
      const h = await t.http().get(`/api/outcomes/${ev.main.HOME.id}/history`).expect(200);
      expect(h.body.map((x: { odds: number }) => x.odds)).toContain(2.5);
    });

    it('маржа ринку, турніру і дисципліни застосовується за ієрархією', async () => {
      const ev = await createEvent(t, admin.auth);
      const implied = async () => Object.values(await odds(ev.marketId)).reduce((a, k) => a + 1 / k, 0);

      await t.http().patch(`/api/admin/markets/${ev.marketId}`).set(admin.auth).send({ margin: 0.1 }).expect(200);
      expect(await implied()).toBeCloseTo(1.1, 1);

      await t.http().patch(`/api/admin/markets/${ev.marketId}`).set(admin.auth).send({ margin: null }).expect(200);
      const football = await t.prisma.sport.findUniqueOrThrow({ where: { code: 'football' } });
      await t.http().patch(`/api/admin/sports/${football.id}/margin`).set(admin.auth).send({ margin: 0.02 }).expect(200);
      expect(await implied()).toBeCloseTo(1.02, 1);
      await t.http().patch(`/api/admin/sports/${football.id}/margin`).set(admin.auth).send({ margin: null }).expect(200);

      const tr = await t.prisma.event.findUniqueOrThrow({ where: { id: ev.id } });
      await t.http().patch(`/api/admin/tournaments/${tr.tournamentId}/margin`).set(admin.auth).send({ margin: 0.15 }).expect(200);
      expect(await implied()).toBeCloseTo(1.15, 1);
      await t.http().patch(`/api/admin/tournaments/${tr.tournamentId}/margin`).set(admin.auth).send({ margin: null }).expect(200);
    });

    it('зміна глобальної маржі в налаштуваннях перераховує відкриті ринки', async () => {
      const ev = await createEvent(t, admin.auth);
      await t.http().put('/api/admin/settings').set(admin.auth).send({ margin: 0.12 }).expect(200);
      const implied = Object.values(await odds(ev.marketId)).reduce((a, k) => a + 1 / k, 0);
      expect(implied).toBeCloseTo(1.12, 1);
      const s = await t.http().get('/api/admin/settings').set(admin.auth).expect(200);
      expect(s.body.margin).toBe(0.12);
      await t.http().put('/api/admin/settings').set(admin.auth).send({ margin: 0.06 }).expect(200);
      await t.http().put('/api/admin/settings').set(admin.auth).send({ margin: 0.9 }).expect(400);
    });

    it('вимкнений автоперерахунок не змінює коефіцієнти після ставок', async () => {
      const u = await createUser(t, { balance: 20_000 });
      const ev = await createEvent(t, admin.auth);
      await t.http().patch(`/api/admin/markets/${ev.marketId}`).set(admin.auth).send({ autoPricing: false }).expect(200);
      const before = await odds(ev.marketId);
      await t.http().post('/api/bets').set(u.auth)
        .send({ type: 'SINGLE', stake: 10_000, selections: [{ outcomeId: ev.main.HOME.id, odds: before.HOME }] }).expect(201);
      await new Promise((r) => setTimeout(r, 300));
      expect(await odds(ev.marketId)).toEqual(before);
    });
  });

  describe('користувачі та аудит', () => {
    it('пошук користувачів, зміна ролі, блокування; усі дії – у журналі аудиту', async () => {
      const u = await createUser(t);
      const list = await t.http().get(`/api/admin/users?q=${encodeURIComponent(u.email)}`).set(admin.auth).expect(200);
      expect(list.body.items).toHaveLength(1);
      await t.http().get(`/api/admin/users/${u.user.id}`).set(admin.auth).expect(200);

      await t.http().patch(`/api/admin/users/${u.user.id}/role`).set(admin.auth).send({ role: 'ADMIN' }).expect(200);
      await t.http().patch(`/api/admin/users/${u.user.id}/role`).set(admin.auth).send({ role: 'PLAYER' }).expect(200);
      await t.http().post(`/api/admin/users/${u.user.id}/block`).set(admin.auth).send({}).expect(200);
      await t.http().post(`/api/admin/users/${u.user.id}/unblock`).set(admin.auth).send({}).expect(200);

      // адмін не може заблокувати сам себе
      await t.http().post(`/api/admin/users/${admin.user.id}/block`).set(admin.auth).send({}).expect(400);

      const audit = await t.http().get('/api/admin/audit').set(admin.auth).expect(200);
      const actions = audit.body.items.map((a: { action: string }) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['USER_ROLE', 'USER_BLOCK', 'USER_UNBLOCK', 'EVENT_CREATE', 'SETTINGS_UPDATE']));
    });
  });

  describe('сповіщення і підтримка', () => {
    it('звернення гравця, відповідь оператора, сповіщення і закриття', async () => {
      const u = await createUser(t);
      const ticket = await t.http().post('/api/support/tickets').set(u.auth).send({ subject: 'Питання щодо ставки', message: 'Коли розрахують?' }).expect(201);
      const tid = ticket.body.id;

      const queue = await t.http().get('/api/admin/support/tickets').set(admin.auth).expect(200);
      const items = Array.isArray(queue.body) ? queue.body : queue.body.items;
      expect(items.map((x: { id: string }) => x.id)).toContain(tid);
      await t.http().post(`/api/admin/support/tickets/${tid}/messages`).set(admin.auth).send({ body: 'Після завершення матчу' }).expect(201);

      const mine = await t.http().get(`/api/support/tickets/${tid}`).set(u.auth).expect(200);
      expect(mine.body.status).toBe('ANSWERED');
      expect(mine.body.messages).toHaveLength(2);

      const notes = await t.http().get('/api/notifications').set(u.auth).expect(200);
      expect(notes.body.items.map((n: { type: string }) => n.type)).toContain('SUPPORT_REPLY');
      await t.http().post('/api/notifications/read-all').set(u.auth).expect(201);

      await t.http().post(`/api/support/tickets/${tid}/close`).set(u.auth).expect(201);
      // інший гравець не бачить чужого звернення
      const other = await createUser(t);
      await t.http().get(`/api/support/tickets/${tid}`).set(other.auth).expect(404);
    });
  });

  describe('синхронізація', () => {
    it('без ключів API працює тестовий адаптер: події створюються разом з ринками', async () => {
      const r = await t.http().post('/api/admin/sync').set(admin.auth).expect(200);
      expect(r.body.created).toBeGreaterThan(0);
      const ev = await t.prisma.event.findFirstOrThrow({ where: { provider: 'mock' }, include: { markets: true } });
      expect(ev.markets.length).toBeGreaterThan(0);
    }, 180_000);
  });
});
