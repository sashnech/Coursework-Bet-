import { Injectable } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { MailService } from '../mail/mail.service';

export type NotificationType =
  | 'BET_WON'
  | 'BET_LOST'
  | 'BET_REFUNDED'
  | 'DEPOSIT'
  | 'BONUS'
  | 'SUPPORT_REPLY'
  | 'LIMITS'
  | 'SYSTEM';

/**
 * сповіщення: запис у БД, миттєва доставка через WebSocket
 * і лист на пошту для важливих подій, якщо користувач не вимкнув.
 * у БД лише тип і параметри, текст складає клієнт мовою інтерфейсу
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rt: RealtimeGateway,
    private readonly mail: MailService,
  ) {}

  /**
   * створює сповіщення, шле його через WebSocket і, якщо треба, листом;
   * враховує, чи вимкнув користувач сповіщення про ставки чи підтримку
   */
  async notify(userId: string, type: NotificationType, params: Record<string, unknown> = {}) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return;
    // користувач може вимкнути сповіщення про ставки чи підтримку
    if (type.startsWith('BET_') && !user.notifyBets) return;
    if (type === 'SUPPORT_REPLY' && !user.notifySupport) return;

    const n = await this.prisma.notification.create({
      data: { userId, type, params: params as never },
    });
    this.rt.toUser(userId, 'notification', n);

    if (user.notifyEmail) {
      if (type === 'BET_WON' || type === 'BET_LOST' || type === 'BET_REFUNDED') {
        const status = ({ BET_WON: 'WON', BET_LOST: 'LOST', BET_REFUNDED: 'REFUNDED' } as const)[type];
        await this.mail.send(user.email, user.language, {
          kind: 'betSettled',
          status,
          amount: String(params.amount ?? 0),
          betId: String(params.betId ?? ''),
        });
      } else if (type === 'SUPPORT_REPLY') {
        await this.mail.send(user.email, user.language, {
          kind: 'supportReply',
          subject: String(params.subject ?? ''),
        });
      }
    }
  }

  /** сповіщення користувача, від нових до старих */
  list(userId: string, onlyUnread = false) {
    return this.prisma.notification.findMany({
      where: { userId, ...(onlyUnread ? { readAt: null } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  /** скільки непрочитаних */
  unreadCount(userId: string) {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  /** позначає прочитаним одне сповіщення або, без `id`, усі */
  markRead(userId: string, id?: string) {
    return this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(id ? { id } : {}) },
      data: { readAt: new Date() },
    });
  }
}
