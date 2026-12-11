import { INestApplication, ValidationPipe } from '@nestjs/common';

/**
 * спільне налаштування http-застосунку для main.ts і e2e-тестів,
 * щоб тести перевіряли ту саму конфігурацію, що й прод
 *
 * @param app застосунок Nest
 */
export function configureApp(app: INestApplication) {
  // за nginx справжня IP клієнта лежить у X-Forwarded-For,
  // без цього ліміти запитів і спроб входу рахувались би на всіх разом
  if (process.env.TRUST_PROXY) {
    const v = process.env.TRUST_PROXY;
    app.getHttpAdapter().getInstance().set('trust proxy', /^\d+$/.test(v) ? Number(v) : v);
  }
  app.setGlobalPrefix('api');
  // CORS: дозволені лише адреси фронтенду (WEB_URL і CORS_ORIGINS через кому);
  // з nginx фронт і API на одному походженні, тож CORS там не потрібен
  const origins = [process.env.WEB_URL, ...(process.env.CORS_ORIGINS ?? '').split(',')]
    .map((o) => o?.trim())
    .filter((o): o is string => !!o);
  app.enableCors({ origin: origins.length ? origins : false, credentials: true });
  // не світимо технологію сервера в X-Powered-By
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  // у відповідях особисті дані (баланс, ставки), тому браузер і проксі не мають їх кешувати
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // валідація за DTO, зайві поля відкидаються
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  return app;
}
