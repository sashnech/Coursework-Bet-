import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';

/**
 * службовий стан синхронізації: коли востаннє запускались задачі, скільки витрачено запитів, рейтинги.
 * лежить у БД (Setting, ключі state:*), щоб рестарт сервера не скидав лічильники
 * і не провокував зайвих запитів до обмежених API
 */
@Injectable()
export class SyncState {
  constructor(private readonly prisma: PrismaService) {}

  async get<T>(key: string, fallback: T): Promise<T> {
    const row = await this.prisma.setting.findUnique({ where: { key: `state:${key}` } });
    return (row?.value as T) ?? fallback;
  }

  /** зберігає службовий стан (ключ `state:<key>` у Setting) */
  async set(key: string, value: unknown) {
    await this.prisma.setting.upsert({
      where: { key: `state:${key}` },
      create: { key: `state:${key}`, value: value as never },
      update: { value: value as never },
    });
  }

  /** чи минуло intervalMin хв з останнього запуску задачі */
  async due(task: string, intervalMin: number) {
    const last = await this.get<number>(`last:${task}`, 0);
    return Date.now() - last >= intervalMin * 60_000;
  }

  /** запам'ятовує час останнього запуску задачі */
  markRun(task: string) {
    return this.set(`last:${task}`, Date.now());
  }

  /** добовий лічильник запитів (за UTC-датою) */
  dayKey(prefix: string) {
    return `${prefix}:${new Date().toISOString().slice(0, 10)}`;
  }
}
