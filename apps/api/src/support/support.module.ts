import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsString, MaxLength, MinLength } from 'class-validator';
import { Prisma, TicketStatus } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser, Roles } from '../common/auth.decorators';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../common/audit.service';

class CreateTicketDto {
  @IsString() @MinLength(3) @MaxLength(120) subject: string;
  @IsString() @MinLength(1) @MaxLength(4000) message: string;
}

class MessageDto {
  @IsString() @MinLength(1) @MaxLength(4000) body: string;
}

class StatusDto {
  @IsEnum(TicketStatus) status: TicketStatus;
}

const ticketInclude = {
  user: { select: { id: true, nickname: true, email: true } },
  messages: {
    orderBy: { createdAt: 'asc' },
    include: { author: { select: { nickname: true } } },
  },
} satisfies Prisma.SupportTicketInclude;

/**
 * чат підтримки; повідомлення лежать у БД, тож якщо оператор офлайн,
 * вони його дочекаються, а в реальному часі йдуть через WebSocket (подія "support")
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rt: RealtimeGateway,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  listForUser(userId: string) {
    return this.prisma.supportTicket.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { messages: true } } },
    });
  }

  listAll(status?: TicketStatus) {
    return this.prisma.supportTicket.findMany({
      where: status ? { status } : {},
      orderBy: { updatedAt: 'desc' },
      include: {
        user: { select: { nickname: true, email: true } },
        _count: { select: { messages: true } },
      },
      take: 200,
    });
  }

  async get(id: string, userId?: string) {
    const t = await this.prisma.supportTicket.findUnique({ where: { id }, include: ticketInclude });
    if (!t || (userId && t.userId !== userId)) throw new NotFoundException('TICKET_NOT_FOUND');
    return t;
  }

  async create(userId: string, dto: CreateTicketDto) {
    const t = await this.prisma.supportTicket.create({
      data: {
        userId,
        subject: dto.subject,
        messages: { create: { authorId: userId, body: dto.message } },
      },
      include: ticketInclude,
    });
    this.rt.toAdmins('support', { ticketId: t.id, kind: 'new' });
    return t;
  }

  async addMessage(ticketId: string, author: AuthUser, body: string, asStaff: boolean) {
    const t = await this.get(ticketId, asStaff ? undefined : author.id);
    if (t.status === 'CLOSED' && !asStaff) throw new BadRequestException('TICKET_CLOSED');
    const msg = await this.prisma.supportMessage.create({
      data: { ticketId, authorId: author.id, isStaff: asStaff, body },
      include: { author: { select: { nickname: true } } },
    });
    await this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: { status: asStaff ? 'ANSWERED' : 'OPEN' },
    });
    this.rt.toUser(t.userId, 'support', { ticketId, message: msg });
    this.rt.toAdmins('support', { ticketId, message: msg });
    if (asStaff) {
      await this.notifications.notify(t.userId, 'SUPPORT_REPLY', { ticketId, subject: t.subject });
    }
    return msg;
  }

  async setStatus(ticketId: string, status: TicketStatus, by: AuthUser) {
    const t = await this.get(ticketId, by.role === 'ADMIN' ? undefined : by.id);
    await this.prisma.supportTicket.update({ where: { id: t.id }, data: { status } });
    if (by.role === 'ADMIN') {
      await this.audit.log(by.id, 'TICKET_STATUS', 'SupportTicket', t.id, { status });
    }
    this.rt.toUser(t.userId, 'support', { ticketId, status });
    this.rt.toAdmins('support', { ticketId, status });
    return { ok: true };
  }
}

@ApiTags('Підтримка')
@ApiBearerAuth()
@Controller('support/tickets')
export class SupportController {
  constructor(private readonly svc: SupportService) {}

  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.svc.listForUser(u.id);
  }

  @Post()
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateTicketDto) {
    return this.svc.create(u.id, dto);
  }

  @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(id, u.id);
  }

  @Post(':id/messages')
  message(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageDto) {
    return this.svc.addMessage(id, u, dto.body, false);
  }

  @Post(':id/close')
  close(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.setStatus(id, 'CLOSED', { ...u, role: 'PLAYER' });
  }
}

@ApiTags('Адмін: підтримка')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/support/tickets')
export class AdminSupportController {
  constructor(private readonly svc: SupportService) {}

  @Get()
  list(@Query('status') status?: TicketStatus) {
    return this.svc.listAll(status || undefined);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(id);
  }

  @Post(':id/messages')
  message(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageDto) {
    return this.svc.addMessage(id, u, dto.body, true);
  }

  @Patch(':id')
  status(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto) {
    return this.svc.setStatus(id, dto.status, u);
  }
}

@Module({
  controllers: [SupportController, AdminSupportController],
  providers: [SupportService],
})
export class SupportModule {}
