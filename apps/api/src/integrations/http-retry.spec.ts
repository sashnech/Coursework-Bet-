import { Logger } from '@nestjs/common';

process.env.API_RETRY_DELAY_MS = '1';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getJson } = require('./api.providers') as typeof import('./api.providers');

/** повтори запитів до зовнішніх API: тимчасові помилки повторюємо, постійні ні */
describe('getJson – повтори при тимчасових помилках', () => {
  const log = { warn: jest.fn() } as unknown as Logger;
  const ok = (body: unknown) => ({ ok: true, status: 200, headers: new Headers(), json: async () => body });
  const fail = (status: number) => ({ ok: false, status, headers: new Headers(), json: async () => ({}) });
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('повторює після 503 і мережевого збою та повертає дані', async () => {
    const f = jest.fn()
      .mockResolvedValueOnce(fail(503))
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(ok({ a: 1 }));
    global.fetch = f as never;
    const r = await getJson<{ a: number }>('https://x.test/a', {}, log);
    expect(r.data).toEqual({ a: 1 });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('після 3 невдалих спроб повертає data = null, не кидаючи виняток', async () => {
    const f = jest.fn().mockResolvedValue(fail(500));
    global.fetch = f as never;
    expect((await getJson('https://x.test/b', {}, log)).data).toBeNull();
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('помилки клієнта (401, 404) не повторює – вони не зникнуть, а квоту витрачають', async () => {
    const f = jest.fn().mockResolvedValue(fail(401));
    global.fetch = f as never;
    expect((await getJson('https://x.test/c', {}, log)).data).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
  });
});
