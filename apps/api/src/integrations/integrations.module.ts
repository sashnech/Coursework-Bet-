import { Global, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiFootballProvider, PandaScoreProvider, TheOddsApiProvider } from './api.providers';
import { MockFixturesProvider } from './mock.providers';
import { FIXTURES_PROVIDERS, FixturesProvider, ODDS_PROVIDERS, OddsProvider, SportCode } from './provider.types';
import { SyncService } from './sync.service';
import { SyncState } from './sync-state';

/**
 * вибір адаптерів за ключами в .env:
 *  - API_FOOTBALL_KEY → футбол з API-Football, інакше тестові дані
 *  - PANDASCORE_KEY   → CS2 і Dota 2 з PandaScore, інакше тестові дані
 *  - THE_ODDS_API_KEY → коефіцієнти футболу з The Odds API (без ключа й для УПЛ з моделі)
 */
@Global()
@Module({
  providers: [
    {
      provide: FIXTURES_PROVIDERS,
      inject: [ConfigService, SyncState],
      useFactory: (c: ConfigService, state: SyncState): FixturesProvider[] => {
        const list: FixturesProvider[] = [];
        const mockSports: SportCode[] = [];
        const af = c.get<string>('API_FOOTBALL_KEY');
        const ps = c.get<string>('PANDASCORE_KEY');
        if (af) list.push(new ApiFootballProvider(af, state));
        else mockSports.push('football');
        if (ps) list.push(new PandaScoreProvider(ps));
        else mockSports.push('cs2', 'dota2');
        if (mockSports.length) list.push(new MockFixturesProvider(mockSports));
        new Logger('Integrations').log(
          `Джерела подій: ${list.map((p) => `${p.name}(${p.sports.join(',')})`).join(', ')}`,
        );
        return list;
      },
    },
    {
      provide: ODDS_PROVIDERS,
      inject: [ConfigService, SyncState],
      useFactory: (c: ConfigService, state: SyncState): OddsProvider[] => {
        const key = c.get<string>('THE_ODDS_API_KEY');
        return key ? [new TheOddsApiProvider(key, state)] : [];
      },
    },
    SyncState,
    SyncService,
  ],
  exports: [SyncService],
})
export class IntegrationsModule implements OnApplicationBootstrap {
  constructor(private readonly sync: SyncService) {}

  /** перший цикл синхронізації після старту, у фоні, щоб не гальмувати запуск */
  onApplicationBootstrap() {
    // SYNC_DISABLED=true вимикає фонову синхронізацію (e2e і навантажувальні тести)
    if (process.env.SYNC_DISABLED === 'true') return;
    setTimeout(() => void this.sync.bootstrap(), 2000);
  }
}
