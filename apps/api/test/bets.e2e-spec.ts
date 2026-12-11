import { balanceOf, createEvent, createTestApp, createUser, settle, startEvent, TestApp } from './helpers';

/** прийняття ставок, перерахунок коефіцієнтів і розрахунок за результатами */
describe('Ставки та розрахунок (e2e)', () => {
  let t: TestApp;
  let admin: Awaited<ReturnType<typeof createUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    admin = await createUser(t, { role: 'ADMIN' });
  });
  afterAll(() => t.app.close());

  const bet = (auth: Record<string, string>, body: object) => t.http().post('/api/bets').set(auth).send(body);
  const result = (eventId: string, scoreHome: number, scoreAway: number) =>
    t.http().post(`/api/admin/events/${eventId}/result`).set(admin.auth).send({ scoreHome, scoreAway });

  describe('прийняття ставки', () => {
    it('ординар: списує суму, фіксує коефіцієнт і рахує можливий виграш', async () => {
      const u = await createUser(t, { balance: 500 });
      const ev = await createEvent(t, admin.auth);
      const o = ev.main.HOME;
      const r = await bet(u.auth, { type: 'SINGLE', stake: 100, selections: [{ outcomeId: o.id, odds: o.odds }] }).expect(201);
      expect(r.body).toMatchObject({ status: 'PENDING', stake: 100, totalOdds: o.odds });
      expect(r.body.potentialWin).toBeCloseTo(100 * o.odds, 2);
      expect(await balanceOf(t, u.user.id)).toBe(400);
      const tx = await t.prisma.transaction.findFirstOrThrow({ where: { userId: u.user.id, type: 'BET' } });
      expect(Number(tx.amount)).toBe(-100);
      expect(Number(tx.balanceAfter)).toBe(400);
    });

    it('перевіряє кількість виходів і мінімальну суму', async () => {
      const u = await createUser(t);
      const ev = await createEvent(t, admin.auth);
      const s = { outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds };
      const s2 = { outcomeId: ev.main.AWAY.id, odds: ev.main.AWAY.odds };
      // порожній список відсіює ще DTO-валідація
      await bet(u.auth, { type: 'SINGLE', stake: 10, selections: [] }).expect(400);
      expect((await bet(u.auth, { type: 'SINGLE', stake: 10, selections: [s, s2] }).expect(400)).body.message).toBe('SINGLE_NEEDS_ONE');
      expect((await bet(u.auth, { type: 'EXPRESS', stake: 10, selections: [s] }).expect(400)).body.message).toBe('EXPRESS_SELECTIONS_COUNT');
      expect((await bet(u.auth, { type: 'SINGLE', stake: 0.5, selections: [s] }).expect(400)).body.message).toBe('STAKE_TOO_LOW');
      expect((await bet(u.auth, { type: 'EXPRESS', stake: 10, selections: [s, s] }).expect(400)).body.message).toBe('DUPLICATE_SELECTION');
    });

    it('експрес не може містити два виходи однієї події', async () => {
      const u = await createUser(t);
      const ev = await createEvent(t, admin.auth);
      const r = await bet(u.auth, {
        type: 'EXPRESS',
        stake: 10,
        selections: [
          { outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds },
          { outcomeId: ev.main.DRAW.id, odds: ev.main.DRAW.odds },
        ],
      }).expect(400);
      expect(r.body.message).toBe('SAME_EVENT_IN_EXPRESS');
    });

    it('якщо коефіцієнт змінився – 409 з новими значеннями; з acceptOddsChanges ставка приймається за новим', async () => {
      const u = await createUser(t);
      const ev = await createEvent(t, admin.auth);
      const o = ev.main.AWAY;
      const r = await bet(u.auth, { type: 'SINGLE', stake: 10, selections: [{ outcomeId: o.id, odds: o.odds + 0.5 }] }).expect(409);
      expect(r.body.message).toBe('ODDS_CHANGED');
      expect(r.body.changed).toEqual([{ outcomeId: o.id, odds: o.odds }]);
      const ok = await bet(u.auth, { type: 'SINGLE', stake: 10, acceptOddsChanges: true, selections: [{ outcomeId: o.id, odds: o.odds + 0.5 }] }).expect(201);
      expect(ok.body.totalOdds).toBe(o.odds);
    });

    it('не приймає ставки на подію, що почалась, і на призупинений ринок', async () => {
      const u = await createUser(t);
      const started = await createEvent(t, admin.auth);
      await startEvent(t, started.id);
      const s1 = { outcomeId: started.main.HOME.id, odds: started.main.HOME.odds };
      expect((await bet(u.auth, { type: 'SINGLE', stake: 10, selections: [s1] }).expect(400)).body.message).toBe('EVENT_STARTED');

      const ev = await createEvent(t, admin.auth);
      await t.http().patch(`/api/admin/markets/${ev.marketId}`).set(admin.auth).send({ status: 'SUSPENDED' }).expect(200);
      const s2 = { outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds };
      expect((await bet(u.auth, { type: 'SINGLE', stake: 10, selections: [s2] }).expect(400)).body.message).toBe('MARKET_SUSPENDED');
    });

    it('недостатньо коштів – ставка не створюється, баланс не змінюється', async () => {
      const u = await createUser(t, { balance: 50 });
      const ev = await createEvent(t, admin.auth);
      const r = await bet(u.auth, { type: 'SINGLE', stake: 100, selections: [{ outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds }] }).expect(400);
      expect(r.body.message).toBe('INSUFFICIENT_FUNDS');
      expect(await balanceOf(t, u.user.id)).toBe(50);
      expect(await t.prisma.bet.count({ where: { userId: u.user.id } })).toBe(0);
    });

    it('перевищення максимального виграшу відхиляється', async () => {
      const u = await createUser(t, { balance: 100_000 });
      const ev = await createEvent(t, admin.auth);
      const r = await bet(u.auth, { type: 'SINGLE', stake: 90_000, selections: [{ outcomeId: ev.main.AWAY.id, odds: ev.main.AWAY.odds }] }).expect(400);
      expect(r.body.message).toBe('MAX_WIN_EXCEEDED');
    });

    it('паралельні ставки не призводять до від\'ємного балансу (блокування гаманця)', async () => {
      const u = await createUser(t, { balance: 100 });
      const ev = await createEvent(t, admin.auth);
      const s = { outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds };
      // 10 одночасних ставок по 30 VC при балансі 100: пройти можуть лише 3
      const res = await Promise.all(Array.from({ length: 10 }, () => bet(u.auth, { type: 'SINGLE', stake: 30, acceptOddsChanges: true, selections: [s] })));
      const ok = res.filter((r) => r.status === 201).length;
      expect(ok).toBe(3);
      expect(await balanceOf(t, u.user.id)).toBe(10);
    });

    it('після великої ставки коефіцієнт популярного виходу знижується, протилежного – зростає', async () => {
      const u = await createUser(t, { balance: 20_000 });
      const ev = await createEvent(t, admin.auth);
      const before = ev.main;
      await bet(u.auth, { type: 'SINGLE', stake: 10_000, selections: [{ outcomeId: before.HOME.id, odds: before.HOME.odds }] }).expect(201);
      await settle();
      const after = await t.prisma.outcome.findMany({ where: { marketId: ev.marketId } });
      const odds = Object.fromEntries(after.map((o) => [o.code, Number(o.odds)]));
      expect(odds.HOME).toBeLessThan(before.HOME.odds);
      expect(odds.AWAY).toBeGreaterThan(before.AWAY.odds);
      const history = await t.prisma.oddsHistory.count({ where: { outcomeId: before.HOME.id, reason: 'AUTO' } });
      expect(history).toBe(1);
    });
  });

  describe('розрахунок', () => {
    it('ординар: виграш зараховується на баланс, програш – ні', async () => {
      const winner = await createUser(t, { balance: 100 });
      const loser = await createUser(t, { balance: 100 });
      const ev = await createEvent(t, admin.auth);
      const home = ev.main.HOME, away = ev.main.AWAY;
      await bet(winner.auth, { type: 'SINGLE', stake: 100, selections: [{ outcomeId: home.id, odds: home.odds }] }).expect(201);
      await bet(loser.auth, { type: 'SINGLE', stake: 100, selections: [{ outcomeId: away.id, odds: away.odds }] }).expect(201);
      await startEvent(t, ev.id);

      const r = await result(ev.id, 2, 1).expect(200);
      expect(r.body).toMatchObject({ settled: 2, won: 1, lost: 1 });
      expect(await balanceOf(t, winner.user.id)).toBeCloseTo(100 * home.odds, 2);
      expect(await balanceOf(t, loser.user.id)).toBe(0);

      const notif = await t.prisma.notification.findMany({ where: { userId: winner.user.id } });
      expect(notif.map((n) => n.type)).toContain('BET_WON');
    });

    it('повторне підтвердження результату відхиляється і не нараховує виграш вдруге', async () => {
      const u = await createUser(t, { balance: 100 });
      const ev = await createEvent(t, admin.auth);
      await bet(u.auth, { type: 'SINGLE', stake: 100, selections: [{ outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds }] }).expect(201);
      await startEvent(t, ev.id);
      await result(ev.id, 1, 0).expect(200);
      const once = await balanceOf(t, u.user.id);
      expect((await result(ev.id, 1, 0).expect(400)).body.message).toBe('RESULT_ALREADY_CONFIRMED');
      expect(await balanceOf(t, u.user.id)).toBe(once);
    });

    it('результат події, що ще не почалась, не приймається', async () => {
      const ev = await createEvent(t, admin.auth);
      expect((await result(ev.id, 1, 0).expect(400)).body.message).toBe('EVENT_NOT_STARTED');
    });

    it('кіберспорт: рахунок має відповідати формату серії', async () => {
      const ev = await createEvent(t, admin.auth, { sport: 'cs2' });
      await startEvent(t, ev.id);
      expect((await result(ev.id, 3, 0).expect(400)).body.message).toBe('SCORE_INVALID');
      expect((await result(ev.id, 1, 1).expect(400)).body.message).toBe('SCORE_INVALID');
      await result(ev.id, 2, 1).expect(200);
    });

    it('експрес чекає результатів усіх подій і виплачує добуток коефіцієнтів', async () => {
      const u = await createUser(t, { balance: 100 });
      const e1 = await createEvent(t, admin.auth);
      const e2 = await createEvent(t, admin.auth, { sport: 'cs2' });
      const r = await bet(u.auth, {
        type: 'EXPRESS',
        stake: 10,
        selections: [
          { outcomeId: e1.main.HOME.id, odds: e1.main.HOME.odds },
          { outcomeId: e2.main.AWAY.id, odds: e2.main.AWAY.odds },
        ],
      }).expect(201);

      await startEvent(t, e1.id);
      await result(e1.id, 3, 0).expect(200);
      let b = await t.prisma.bet.findUniqueOrThrow({ where: { id: r.body.id } });
      expect(b.status).toBe('PENDING'); // друга подія ще не завершилась

      await startEvent(t, e2.id);
      await result(e2.id, 0, 2).expect(200);
      b = await t.prisma.bet.findUniqueOrThrow({ where: { id: r.body.id } });
      expect(b.status).toBe('WON');
      expect(Number(b.payout)).toBeCloseTo(10 * r.body.totalOdds, 2); // виплата = показаний можливий виграш
      expect(await balanceOf(t, u.user.id)).toBeCloseTo(90 + Number(b.payout), 2);
    });

    it('експрес програє одразу після першого програного виходу', async () => {
      const u = await createUser(t, { balance: 100 });
      const e1 = await createEvent(t, admin.auth);
      const e2 = await createEvent(t, admin.auth);
      const r = await bet(u.auth, {
        type: 'EXPRESS',
        stake: 10,
        selections: [
          { outcomeId: e1.main.HOME.id, odds: e1.main.HOME.odds },
          { outcomeId: e2.main.HOME.id, odds: e2.main.HOME.odds },
        ],
      }).expect(201);
      await startEvent(t, e1.id);
      await result(e1.id, 0, 1).expect(200);
      expect((await t.prisma.bet.findUniqueOrThrow({ where: { id: r.body.id } })).status).toBe('LOST');
    });

    it('скасування події повертає ставки, у експресі вихід рахується з коефіцієнтом 1', async () => {
      const u = await createUser(t, { balance: 100 });
      const e1 = await createEvent(t, admin.auth);
      const e2 = await createEvent(t, admin.auth);
      await bet(u.auth, { type: 'SINGLE', stake: 20, selections: [{ outcomeId: e1.main.DRAW.id, odds: e1.main.DRAW.odds }] }).expect(201);
      const ex = await bet(u.auth, {
        type: 'EXPRESS',
        stake: 10,
        selections: [
          { outcomeId: e1.main.HOME.id, odds: e1.main.HOME.odds },
          { outcomeId: e2.main.HOME.id, odds: e2.main.HOME.odds },
        ],
      }).expect(201);

      const c = await t.http().post(`/api/admin/events/${e1.id}/cancel`).set(admin.auth).send({}).expect(200);
      expect(c.body).toMatchObject({ settled: 1, refunded: 1 }); // ординар; експрес ще чекає e2
      expect(await balanceOf(t, u.user.id)).toBe(90);

      await startEvent(t, e2.id);
      await result(e2.id, 2, 0).expect(200);
      const b = await t.prisma.bet.findUniqueOrThrow({ where: { id: ex.body.id } });
      expect(b.status).toBe('WON');
      expect(Number(b.payout)).toBeCloseTo(10 * e2.main.HOME.odds, 2);
    });

    it('тотал за реальним рахунком: більше 2,5 при 2:1', async () => {
      const u = await createUser(t, { balance: 100 });
      const ev = await createEvent(t, admin.auth, { total: true });
      const over = await t.prisma.outcome.findFirstOrThrow({ where: { code: 'OVER', market: { eventId: ev.id } } });
      await bet(u.auth, { type: 'SINGLE', stake: 10, selections: [{ outcomeId: over.id, odds: Number(over.odds) }] }).expect(201);
      await startEvent(t, ev.id);
      await result(ev.id, 2, 1).expect(200);
      expect(await balanceOf(t, u.user.id)).toBeCloseTo(90 + 10 * Number(over.odds), 2);
    });
  });

  describe('історія і статистика', () => {
    it('показує ставки гравця і статистику; чужі ставки недоступні', async () => {
      const u = await createUser(t, { balance: 100 });
      const other = await createUser(t);
      const ev = await createEvent(t, admin.auth);
      const placed = await bet(u.auth, { type: 'SINGLE', stake: 10, selections: [{ outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds }] }).expect(201);
      await startEvent(t, ev.id);
      await result(ev.id, 1, 0).expect(200);

      const list = await t.http().get('/api/bets').set(u.auth).expect(200);
      expect(list.body.total).toBe(1);
      expect(list.body.items[0].status).toBe('WON');
      await t.http().get(`/api/bets/${placed.body.id}`).set(u.auth).expect(200);
      await t.http().get(`/api/bets/${placed.body.id}`).set(other.auth).expect(400);

      const stats = await t.http().get('/api/bets/stats').set(u.auth).expect(200);
      expect(stats.body).toMatchObject({ count: 1, won: 1, lost: 0, winRate: 100 });
      expect(stats.body.profit).toBeCloseTo(10 * ev.main.HOME.odds - 10, 2);
      expect(stats.body.bySport[0].sport).toBe('football');
      expect(stats.body.balanceHistory.length).toBeGreaterThan(0);
    });
  });
});
