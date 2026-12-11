import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  HttpCode,
  Module,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { EventStatus, Role, UserStatus } from '@prisma/client';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser, Roles } from '../common/auth.decorators';
import { SettingsService } from '../common/settings.service';
import { SyncService } from '../integrations/sync.service';
import { AdminService } from './admin.service';
import {
  CreateEventDto,
  MarginDto,
  ResultDto,
  RoleDto,
  SetOddsDto,
  SettingsDto,
  UpdateEventDto,
  UpdateMarketDto,
} from './admin.dto';

@ApiTags('Адмін: лінія і результати')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin')
export class AdminLineController {
  constructor(
    private readonly svc: AdminService,
    private readonly sync: SyncService,
  ) {}

  @Get('stats')
  stats() {
    return this.svc.stats();
  }

  @Get('events')
  events(
    @Query('status') status?: EventStatus | 'AWAITING',
    @Query('sport') sport?: string,
    @Query('q') q?: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
  ) {
    return this.svc.events({ status: status || undefined, sport: sport || undefined, q: q?.trim() || undefined, page: Math.max(1, page) });
  }

  @Get('events/:id')
  event(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.event(id);
  }

  @Post('events')
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateEventDto) {
    return this.svc.createEvent(u.id, dto);
  }

  @Patch('events/:id')
  update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateEventDto) {
    return this.svc.updateEvent(u.id, id, dto);
  }

  @Post('events/:id/suspend') @HttpCode(200)
  suspend(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.suspendEvent(u.id, id, true);
  }

  @Post('events/:id/resume') @HttpCode(200)
  resume(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.suspendEvent(u.id, id, false);
  }

  /** скасувати подію й повернути всі ставки */
  @Post('events/:id/cancel') @HttpCode(200)
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.cancelEvent(u.id, id);
  }

  /** підтвердити (або ввести) результат і розрахувати ставки */
  @Post('events/:id/result') @HttpCode(200)
  result(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResultDto) {
    return this.svc.confirmResult(u.id, id, dto.scoreHome, dto.scoreAway);
  }

  @Patch('markets/:id')
  market(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMarketDto) {
    return this.svc.updateMarket(u.id, id, dto);
  }

  @Put('markets/:id/odds')
  odds(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetOddsDto) {
    return this.svc.setOdds(u.id, id, dto.odds);
  }

  /** запустити синхронізацію вручну */
  @Post('sync') @HttpCode(200)
  async runSync(@CurrentUser() u: AuthUser) {
    const r = await this.sync.syncAll();
    await this.sync.syncOdds();
    return r;
  }

  @Get('sports')
  sports() {
    return this.svc.sports();
  }

  @Patch('sports/:id/margin')
  sportMargin(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MarginDto) {
    return this.svc.setSportMargin(u.id, id, dto.margin);
  }

  @Patch('tournaments/:id/margin')
  tournamentMargin(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MarginDto) {
    return this.svc.setTournamentMargin(u.id, id, dto.margin);
  }
}

@ApiTags('Адмін: користувачі і налаштування')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin')
export class AdminUsersController {
  constructor(
    private readonly svc: AdminService,
    private readonly settings: SettingsService,
  ) {}

  @Get('users')
  users(
    @Query('q') q?: string,
    @Query('status') status?: UserStatus,
    @Query('role') role?: Role,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1,
  ) {
    return this.svc.users({ q: q?.trim() || undefined, status: status || undefined, role: role || undefined, page: Math.max(1, page) });
  }

  @Get('users/:id')
  user(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.user(id);
  }

  @Post('users/:id/block') @HttpCode(200)
  block(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.setUserStatus(u.id, id, 'BLOCKED');
  }

  @Post('users/:id/unblock') @HttpCode(200)
  unblock(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.setUserStatus(u.id, id, 'ACTIVE');
  }

  @Patch('users/:id/role')
  role(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RoleDto) {
    return this.svc.setUserRole(u.id, id, dto.role);
  }

  @Get('settings')
  getSettings() {
    return this.settings.get();
  }

  @Put('settings')
  putSettings(@CurrentUser() u: AuthUser, @Body() dto: SettingsDto) {
    return this.svc.updateSettings(u.id, dto);
  }

  @Get('audit')
  audit(@Query('page', new DefaultValuePipe(1), ParseIntPipe) page = 1) {
    return this.svc.auditLog(Math.max(1, page));
  }
}

@Module({
  controllers: [AdminLineController, AdminUsersController],
  providers: [AdminService],
})
export class AdminModule {}
