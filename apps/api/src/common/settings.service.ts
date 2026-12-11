import { Global, Injectable, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/** глобальні налаштування, які адмін міняє в адмінці */
export interface PlatformSettings {
  /** глобальна маржа (частка): 0.06 = 6 % */
  margin: number;
  /** параметри перерахунку коефіцієнтів (див. pricing/pricing.algorithm.ts) */
  pricingAlpha: number;
  pricingMaxShift: number;
  pricingVolumeThreshold: number;
  /** макс. виграш за однією ставкою, VC */
  maxWin: number;
  /** мін. сума ставки, VC */
  minStake: number;
  /** макс. виходів в експресі */
  maxSelections: number;
  /** щоденний бонус, VC */
  dailyBonus: number;
  /** бонус за підтвердження пошти, VC */
  welcomeBonus: number;
  /** автоматично підтверджувати результати з API, без адміна */
  autoConfirmResults: boolean;
}

export const DEFAULT_SETTINGS: PlatformSettings = {
  margin: 0.06,
  pricingAlpha: 0.25,
  pricingMaxShift: 0.1,
  pricingVolumeThreshold: 10000,
  maxWin: 100000,
  minStake: 1,
  maxSelections: 10,
  dailyBonus: 100,
  welcomeBonus: 1000,
  autoConfirmResults: false,
};

/**
 * налаштування платформи (маржа, бонуси, ціноутворення) з таблиці Setting.
 * кешуються в пам'яті; службові ключі синхронізації (`state:*`) сюди не потрапляють
 */
@Injectable()
export class SettingsService {
  // читаються часто (на кожну ставку), тому тримаємо в кеші
  private cache: PlatformSettings | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** поточні налаштування: значення з БД поверх дефолтних */
  async get(): Promise<PlatformSettings> {
    if (this.cache) return this.cache;
    const rows = await this.prisma.setting.findMany();
    // у цій же таблиці лежить стан синхронізації (ключі state:*), його пропускаємо
    const stored = Object.fromEntries(
      rows.filter((r) => r.key in DEFAULT_SETTINGS).map((r) => [r.key, r.value]),
    );
    this.cache = { ...DEFAULT_SETTINGS, ...stored } as PlatformSettings;
    return this.cache;
  }

  /**
   * оновлює лише відомі ключі й скидає кеш
   * @returns налаштування після оновлення
   */
  async update(patch: Partial<PlatformSettings>): Promise<PlatformSettings> {
    const entries = Object.entries(patch).filter(
      ([k, v]) => k in DEFAULT_SETTINGS && v !== undefined,
    );
    await this.prisma.$transaction(
      entries.map(([key, value]) =>
        this.prisma.setting.upsert({
          where: { key },
          create: { key, value: value as never },
          update: { value: value as never },
        }),
      ),
    );
    this.cache = null;
    return this.get();
  }
}

/** глобальний модуль налаштувань */
@Global()
@Module({ providers: [SettingsService], exports: [SettingsService] })
export class SettingsModule {}
