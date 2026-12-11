import {
  Global,
  Injectable,
  Module,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

/** тип клієнта всередині інтерактивної транзакції ($transaction(async (tx) => ...)) */
export type Tx = Prisma.TransactionClient;

/** один клієнт prisma на весь застосунок */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  /** підключаємось до БД на старті */
  async onModuleInit() {
    await this.$connect();
  }

  /** закриваємо підключення при зупинці */
  async onModuleDestroy() {
    await this.$disconnect();
  }
}

@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
/** глобальний модуль БД */
export class PrismaModule {}
