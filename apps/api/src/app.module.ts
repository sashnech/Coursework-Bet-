import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule } from './common/prisma.service';
import { SettingsModule } from './common/settings.service';
import { AuditModule } from './common/audit.service';
import { AuthGuard } from './common/auth.guard';
import { MailModule } from './mail/mail.service';
import { RealtimeModule } from './realtime/realtime.gateway';
import { NotificationsModule } from './notifications/notifications.module';
import { WalletModule } from './wallet/wallet.module';
import { ResponsibleModule } from './responsible/responsible.module';
import { PricingModule } from './pricing/pricing.module';
import { SettlementModule } from './settlement/settlement.service';
import { IntegrationsModule } from './integrations/integrations.module';
import { AuthModule } from './auth/auth.module';
import { CatalogModule } from './catalog/catalog.module';
import { BetsModule } from './bets/bets.module';
import { PaymentsModule } from './payments/payments.module';
import { SupportModule } from './support/support.module';
import { AdminModule } from './admin/admin.module';

/**
 * кореневий модуль; бекенд це модульний моноліт, кожен модуль відповідає за свою частину,
 * а спільні сервіси (БД, налаштування, аудит, пошта, WebSocket) глобальні
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    JwtModule.register({ global: true }),
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    // загальний ліміт запитів з однієї IP: за замовчуванням 300 за хвилину
    // (THROTTLE_LIMIT дозволяє підняти його для навантажувальних тестів)
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.THROTTLE_LIMIT ?? 300) }]),
    PrismaModule,
    SettingsModule,
    AuditModule,
    MailModule,
    RealtimeModule,
    NotificationsModule,
    WalletModule,
    ResponsibleModule,
    PricingModule,
    SettlementModule,
    IntegrationsModule,
    AuthModule,
    CatalogModule,
    BetsModule,
    PaymentsModule,
    SupportModule,
    AdminModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
  ],
})
export class AppModule {}
