import { Global, Injectable, Module } from '@nestjs/common';
import { PrismaService, Tx } from './prisma.service';

/** журнал аудиту: сюди пишеться кожна зміна від адміна */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  log(
    adminId: string,
    action: string,
    entity: string,
    entityId: string | null,
    details: Record<string, unknown> = {},
    tx?: Tx,
  ) {
    return (tx ?? this.prisma).auditLog.create({
      data: { adminId, action, entity, entityId, details: details as never },
    });
  }
}

/** глобальний модуль аудиту */
@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
