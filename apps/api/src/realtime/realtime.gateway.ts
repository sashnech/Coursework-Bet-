import { Global, Logger, Module } from '@nestjs/common';
import {
  OnGatewayConnection,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthGuard } from '../common/auth.guard';

/**
 * шлюз Socket.IO для подій у реальному часі:
 *  - odds: нові коефіцієнти (усім)
 *  - market: зміна статусу ринку чи події (усім)
 *  - notification: нове сповіщення (лише користувачу)
 *  - balance: новий баланс (лише користувачу)
 *  - support: нове повідомлення в чаті підтримки (користувачу й адмінам)
 * гість теж може підключитись і бачити коефіцієнти, залогінений передає токен у handshake.auth.token
 */
@WebSocketGateway({ path: '/socket.io', cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection {
  private readonly log = new Logger(RealtimeGateway.name);
  @WebSocketServer() server: Server;

  constructor(private readonly auth: AuthGuard) {}

  /**
   * з валідним токеном клієнт потрапляє у свою кімнату, адмін ще й у кімнату адмінів;
   * гості отримують лише загальні оновлення (коефіцієнти, статуси подій)
   */
  async handleConnection(client: Socket) {
    const token = client.handshake.auth?.token as string | undefined;
    if (!token) return;
    const user = await this.auth.verify(token);
    if (!user) return;
    client.data.user = user;
    await client.join(`user:${user.id}`);
    if (user.role === 'ADMIN') await client.join('admins');
  }

  /** повідомлення всім підключеним клієнтам */
  broadcast(event: string, payload: unknown) {
    this.server?.emit(event, payload);
  }

  /** повідомлення всім вкладкам одного користувача */
  toUser(userId: string, event: string, payload: unknown) {
    this.server?.to(`user:${userId}`).emit(event, payload);
  }

  /** повідомлення адмінам */
  toAdmins(event: string, payload: unknown) {
    this.server?.to('admins').emit(event, payload);
  }

  /** розірвати всі з'єднання користувача (після блоку або виходу з усіх сесій) */
  disconnectUser(userId: string) {
    this.server?.in(`user:${userId}`).disconnectSockets(true);
    this.log.log(`Відключено сокети користувача ${userId}`);
  }
}

/** глобальний модуль реалтайму */
@Global()
@Module({ providers: [RealtimeGateway, AuthGuard], exports: [RealtimeGateway, AuthGuard] })
export class RealtimeModule {}
