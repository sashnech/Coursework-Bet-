import { balanceOf, createTestApp, createUser, sentMail, TestApp } from './helpers';

/** реєстрація, підтвердження пошти, вхід, токени й доступ за ролями */
describe('Автентифікація та доступ (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.app.close());

  const reg = (over: Record<string, unknown> = {}) => ({
    email: `new${Date.now()}@test.local`,
    nickname: `nick${Date.now() % 1e6}`,
    birthDate: '2000-01-01',
    password: 'Strong12345',
    acceptTerms: true,
    ...over,
  });

  it('реєстрація → лист підтвердження → підтвердження нараховує вітальний бонус → вхід', async () => {
    const body = reg();
    await t.http().post('/api/auth/register').send(body).expect(201);

    // до підтвердження пошти увійти не можна
    const denied = await t.http().post('/api/auth/login').send({ email: body.email, password: body.password }).expect(403);
    expect(denied.body.message).toBe('EMAIL_NOT_VERIFIED');

    const mail = sentMail.filter((m) => m.to === body.email && m.template.kind === 'verify').pop()!;
    const token = new URL(mail.template.link!).searchParams.get('token');
    await t.http().post('/api/auth/verify-email').send({ token }).expect(200);
    // повторне використання токена неможливе
    await t.http().post('/api/auth/verify-email').send({ token }).expect(400);

    const login = await t.http().post('/api/auth/login').send({ email: body.email, password: body.password }).expect(200);
    expect(login.body.accessToken).toEqual(expect.any(String));
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: body.email } });
    expect(await balanceOf(t, user.id)).toBe(1000);
  });

  it('відхиляє реєстрацію молодше 21 року, слабкий пароль, без згоди з правилами і дублікати', async () => {
    const young = new Date();
    young.setFullYear(young.getFullYear() - 20);
    const r1 = await t.http().post('/api/auth/register').send(reg({ birthDate: young.toISOString().slice(0, 10) })).expect(400);
    expect(r1.body.message).toBe('AGE_RESTRICTED');

    const r2 = await t.http().post('/api/auth/register').send(reg({ password: 'short' })).expect(400);
    expect(r2.body.message).toContain('PASSWORD_WEAK');

    await t.http().post('/api/auth/register').send(reg({ acceptTerms: false })).expect(400);

    const body = reg();
    await t.http().post('/api/auth/register').send(body).expect(201);
    const dup = await t.http().post('/api/auth/register').send({ ...body, nickname: 'other_nick' }).expect(409);
    expect(dup.body.message).toBe('EMAIL_TAKEN');
  });

  it('блокує вхід після 5 невдалих спроб за 15 хвилин', async () => {
    const u = await createUser(t);
    for (let i = 0; i < 5; i++) {
      await t.http().post('/api/auth/login').send({ email: u.email, password: 'Wrong12345' }).expect(401);
    }
    const r = await t.http().post('/api/auth/login').send({ email: u.email, password: 'Test12345' }).expect(429);
    expect(r.body.message).toBe('TOO_MANY_ATTEMPTS');
  });

  it('refresh-токен ротується: старий після використання недійсний', async () => {
    const u = await createUser(t);
    const login = await t.http().post('/api/auth/login').send({ email: u.email, password: 'Test12345' }).expect(200);
    const first = login.body.refreshToken;
    const r = await t.http().post('/api/auth/refresh').send({ refreshToken: first }).expect(200);
    expect(r.body.refreshToken).not.toBe(first);
    await t.http().post('/api/auth/refresh').send({ refreshToken: first }).expect(401);
  });

  it('вихід завершує сесію – токен оновлення більше не діє', async () => {
    const u = await createUser(t);
    const login = await t.http().post('/api/auth/login').send({ email: u.email, password: 'Test12345' }).expect(200);
    await t.http().post('/api/auth/logout').set({ Authorization: `Bearer ${login.body.accessToken}` }).send({}).expect(200);
    await t.http().post('/api/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
  });

  it('відновлення пароля через лист', async () => {
    const u = await createUser(t);
    await t.http().post('/api/auth/forgot-password').send({ email: u.email }).expect(200);
    const mail = sentMail.filter((m) => m.to === u.email && m.template.kind === 'reset').pop()!;
    const token = new URL(mail.template.link!).searchParams.get('token');
    await t.http().post('/api/auth/reset-password').send({ token, password: 'NewPass12345' }).expect(200);
    await t.http().post('/api/auth/login').send({ email: u.email, password: 'NewPass12345' }).expect(200);
  });

  it('розмежування доступу: гість, гравець, адміністратор', async () => {
    // гість бачить лінію, але не особисті дані
    await t.http().get('/api/events').expect(200);
    await t.http().get('/api/bets').expect(401);
    await t.http().get('/api/wallet').expect(401);

    const player = await createUser(t);
    await t.http().get('/api/wallet').set(player.auth).expect(200);
    await t.http().get('/api/admin/stats').set(player.auth).expect(403);

    const admin = await createUser(t, { role: 'ADMIN' });
    await t.http().get('/api/admin/stats').set(admin.auth).expect(200);
  });

  it('підроблений або чужий токен не приймається', async () => {
    await t.http().get('/api/wallet').set({ Authorization: 'Bearer abc.def.ghi' }).expect(401);
  });

  it('заблокований адміністратором гравець не може увійти', async () => {
    const admin = await createUser(t, { role: 'ADMIN' });
    const u = await createUser(t);
    await t.http().post(`/api/admin/users/${u.user.id}/block`).set(admin.auth).send({ reason: 'test' }).expect(200);
    const r = await t.http().post('/api/auth/login').send({ email: u.email, password: 'Test12345' }).expect(403);
    expect(r.body.message).toBe('USER_BLOCKED');
  });
});
