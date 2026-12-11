import { Controller, Get, Global, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser } from '../common/auth.decorators';

@ApiTags('Сповіщення')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly svc: NotificationsService) {}

  /** сповіщення (останні 100); ?unread=true дає лише непрочитані */
  @Get()
  async list(@CurrentUser() u: AuthUser, @Query('unread') unread?: string) {
    const [items, unreadCount] = await Promise.all([
      this.svc.list(u.id, unread === 'true'),
      this.svc.unreadCount(u.id),
    ]);
    return { items, unreadCount };
  }

  /** позначити всі сповіщення прочитаними */
  @Post('read-all')
  async readAll(@CurrentUser() u: AuthUser) {
    await this.svc.markRead(u.id);
    return { ok: true };
  }

  @Post(':id/read')
  async read(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.svc.markRead(u.id, id);
    return { ok: true };
  }
}

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
