import { balanceOf, createEvent, createTestApp, createUser, PASSWORD, TestApp } from './helpers';

/** відповідальна гра, гаманець і поповнення (тестова оплата) */
describe('Відповідальна гра, гаманець, поповнення (e2e)', () => {
  let t: TestApp;
  let admin: Awaited<ReturnType<typeof createUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    admin = await createUser(t, { role: 'ADMIN' });
  });
  afterAll(() => t.app.close());

  /** перевіряє HTTP-статус і показує тіло відповіді, якщо щось не так */
  const status = (r: { status: number; body: any }, code: number) => {
    expect({ status: r.status, body: r.body }).toMatchObject({ status: code });
    return r;
  };
  const single = async (auth: Record<string, string>, stake: number) => {
    const ev = await createEvent(t, admin.auth);
    return t.http().post('/api/bets').set(auth).send({ type: 'SINGLE', stake, selections: [{ outcomeId: ev.main.HOME.id, odds: ev.main.HOME.odds }] });
  };
  const deposit = async (auth: Record<string, string>, amount: number, card = '4242424242424242') => {
    const d = await t.http().post('/api/payments/deposit').set(auth).send({ amount }).expect(201);
    return t.http().post(`/api/payments/${d.body.paymentId}/mock-pay`).set(auth).send({ cardNumber: card, expiry: '12/30', cvc: '123', holder: 'TEST USER' });
  };

  describe('ліміти ставок', () => {
    it('добовий ліміт: ставка, що його перевищує, відхиляється', async () => {
      const u = await createUser(t);
      await t.http().put('/api/responsible/limits').set(u.auth).send({ dailyBetLimit: 100 }).expect(200);
      status(await single(u.auth, 60), 201);
      const r = status(await single(u.auth, 50), 400);
      expect(r.body.message).toBe('DAILY_LIMIT_EXCEEDED');
      status(await single(u.auth, 40), 201);
    });

    it('тижневий ліміт', async () => {
      const u = await createUser(t);
      await t.http().put('/api/responsible/limits').set(u.auth).send({ weeklyBetLimit: 30 }).expect(200);
      expect(status(await single(u.auth, 31), 400).body.message).toBe('WEEKLY_LIMIT_EXCEEDED');
    });

    it('зменшення ліміту діє одразу, збільшення і зняття – через 24 години', async () => {
      const u = await createUser(t);
      await t.http().put('/api/responsible/limits').set(u.auth).send({ dailyBetLimit: 200 }).expect(200);

      const dec = await t.http().put('/api/responsible/limits').set(u.auth).send({ dailyBetLimit: 100 }).expect(200);
      expect(dec.body.dailyBetLimit).toBe(100);
      expect(dec.body.pending).toBeNull();

      const inc = await t.http().put('/api/responsible/limits').set(u.auth).send({ dailyBetLimit: 500 }).expect(200);
      expect(inc.body.dailyBetLimit).toBe(100); // ще діє старий
      expect(inc.body.pending.dailyBetLimit).toBe(500);
      const hours = (new Date(inc.body.pending.effectiveAt).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(23.9);

      // ніби минула доба, відкладена зміна застосовується
      await t.prisma.responsibleLimits.update({ where: { userId: u.user.id }, data: { pendingEffectiveAt: new Date(Date.now() - 1000) } });
      const after = await t.http().get('/api/responsible').set(u.auth).expect(200);
      expect(after.body.dailyBetLimit).toBe(500);
      expect(after.body.pending).toBeNull();

      const remove = await t.http().put('/api/responsible/limits').set(u.auth).send({ dailyBetLimit: null }).expect(200);
      expect(remove.body.dailyBetLimit).toBe(500);
      expect(remove.body.pending.removes.dailyBetLimit).toBe(true);
    });

    it('некоректні значення відхиляються', async () => {
      const u = await createUser(t);
      await t.http().put('/api/responsible/limits').set(u.auth).send({ dailyBetLimit: -5 }).expect(400);
      await t.http().put('/api/responsible/limits').set(u.auth).send({ sessionReminderMinutes: 2 }).expect(400);
      const ok = await t.http().put('/api/responsible/limits').set(u.auth).send({ sessionReminderMinutes: 60 }).expect(200);
      expect(ok.body.sessionReminderMinutes).toBe(60);
    });
  });

  describe('тайм-аут і самовиключення', () => {
    it('потребують пароль і забороняють ставки та поповнення', async () => {
      const u = await createUser(t);
      await t.http().post('/api/responsible/timeout').set(u.auth).send({ hours: 6, password: 'wrong' }).expect(400);
      await t.http().post('/api/responsible/timeout').set(u.auth).send({ hours: 2, password: PASSWORD }).expect(400);
      const r = await t.http().post('/api/responsible/timeout').set(u.auth).send({ hours: 6, password: PASSWORD }).expect(201);
      expect(r.body.timeoutUntil).toBeTruthy();
      expect(status(await single(u.auth, 10), 403).body.message).toBe('TIMEOUT_ACTIVE');
      expect((await t.http().post('/api/payments/deposit').set(u.auth).send({ amount: 100 }).expect(403)).body.message).toBe('TIMEOUT_ACTIVE');
    });

    it('тайм-аут можна лише подовжити, але не скоротити', async () => {
      const u = await createUser(t);
      const long = await t.http().post('/api/responsible/timeout').set(u.auth).send({ hours: 12, password: PASSWORD }).expect(201);
      const short = await t.http().post('/api/responsible/timeout').set(u.auth).send({ hours: 1, password: PASSWORD }).expect(201);
      expect(short.body.timeoutUntil).toBe(long.body.timeoutUntil);
    });

    it('самовиключення', async () => {
      const u = await createUser(t);
      await t.http().post('/api/responsible/self-exclusion').set(u.auth).send({ days: 7, password: PASSWORD }).expect(400);
      const r = await t.http().post('/api/responsible/self-exclusion').set(u.auth).send({ days: 30, password: PASSWORD }).expect(201);
      const days = (new Date(r.body.selfExcludedUntil).getTime() - Date.now()) / 86_400_000;
      expect(Math.round(days)).toBe(30);
      expect(status(await single(u.auth, 10), 403).body.message).toBe('SELF_EXCLUDED');
    });
  });

  describe('гаманець', () => {
    it('щоденний бонус – не частіше ніж раз на 24 години', async () => {
      const u = await createUser(t, { balance: 0 });
      await t.http().post('/api/wallet/daily-bonus').set(u.auth).expect(201);
      expect(await balanceOf(t, u.user.id)).toBe(100);
      expect((await t.http().post('/api/wallet/daily-bonus').set(u.auth).expect(400)).body.message).toBe('BONUS_ALREADY_CLAIMED');
      const w = await t.http().get('/api/wallet').set(u.auth).expect(200);
      expect(w.body.canClaimBonus).toBe(false);
    });

    it('журнал операцій узгоджений з балансом', async () => {
      const u = await createUser(t, { balance: 200 });
      status(await single(u.auth, 50), 201);
      await t.http().post('/api/wallet/daily-bonus').set(u.auth).expect(201);
      const tx = await t.http().get('/api/wallet/transactions').set(u.auth).expect(200);
      expect(tx.body.items.map((x: { type: string }) => x.type)).toEqual(['DAILY_BONUS', 'BET']);
      expect(tx.body.items[0].balanceAfter).toBe(await balanceOf(t, u.user.id));
      const bets = await t.http().get('/api/wallet/transactions?type=BET').set(u.auth).expect(200);
      expect(bets.body.total).toBe(1);
    });
  });

  describe('поповнення (тестова оплата)', () => {
    it('успішна оплата зараховує VC один раз', async () => {
      const u = await createUser(t, { balance: 0 });
      const card = { cardNumber: '4242424242424242', expiry: '12/30', cvc: '123', holder: 'TEST USER' };
      const d = await t.http().post('/api/payments/deposit').set(u.auth).send({ amount: 500 }).expect(201);
      const r = await t.http().post(`/api/payments/${d.body.paymentId}/mock-pay`).set(u.auth).send(card).expect(200);
      expect(r.body).toEqual({ ok: true, balance: 500 });
      const p = await t.http().get(`/api/payments/${d.body.paymentId}`).set(u.auth).expect(200);
      expect(p.body.status).toBe('SUCCEEDED');
      // повторна оплата того самого платежу не зараховує кошти вдруге
      const again = await t.http().post(`/api/payments/${d.body.paymentId}/mock-pay`).set(u.auth).send(card).expect(400);
      expect(again.body.message).toBe('PAYMENT_ALREADY_PROCESSED');
      expect(await balanceOf(t, u.user.id)).toBe(500);
    });

    it('відхилена картка – платіж неуспішний, баланс без змін', async () => {
      const u = await createUser(t, { balance: 0 });
      const r = status(await deposit(u.auth, 500, '4000000000000002'), 400);
      expect(r.body.message).toBe('CARD_DECLINED');
      expect(await balanceOf(t, u.user.id)).toBe(0);
    });

    it('місячний ліміт поповнення', async () => {
      const u = await createUser(t, { balance: 0 });
      await t.http().put('/api/responsible/limits').set(u.auth).send({ monthlyDepositLimit: 600 }).expect(200);
      status(await deposit(u.auth, 500), 200);
      const r = await t.http().post('/api/payments/deposit').set(u.auth).send({ amount: 200 }).expect(400);
      expect(r.body.message).toBe('DEPOSIT_LIMIT_EXCEEDED');
    });

    it('чужий платіж недоступний; сума поза межами – помилка валідації', async () => {
      const a = await createUser(t);
      const b = await createUser(t);
      const d = await t.http().post('/api/payments/deposit').set(a.auth).send({ amount: 100 }).expect(201);
      await t.http().get(`/api/payments/${d.body.paymentId}`).set(b.auth).expect(404);
      await t.http().post('/api/payments/deposit').set(a.auth).send({ amount: 5 }).expect(400);
    });
  });
});
