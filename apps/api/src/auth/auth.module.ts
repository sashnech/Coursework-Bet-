import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService, ClientInfo } from './auth.service';
import {
  ChangePasswordDto,
  EmailDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  ResetPasswordDto,
  TokenDto,
  UpdateProfileDto,
} from './auth.dto';
import type { AuthUser } from '../common/auth.decorators';
import { CurrentUser, Public } from '../common/auth.decorators';
import { PrismaService } from '../common/prisma.service';
import { assertPassword, hashPassword } from '../common/password';

const clientInfo = (req: Request): ClientInfo => ({
  ip: req.ip,
  userAgent: req.headers['user-agent'],
});

@ApiTags('Автентифікація')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public() @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public() @Post('verify-email') @HttpCode(200)
  verify(@Body() dto: TokenDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @Public() @Post('resend-verification') @HttpCode(200)
  resend(@Body() dto: EmailDto) {
    return this.auth.resendVerification(dto.email);
  }

  @Public() @Post('login') @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto, clientInfo(req));
  }

  @Public() @Post('refresh') @HttpCode(200)
  refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    return this.auth.refresh(dto.refreshToken, clientInfo(req));
  }

  @ApiBearerAuth() @Post('logout') @HttpCode(200)
  logout(@CurrentUser() u: AuthUser) {
    return this.auth.logout(u.sessionId);
  }

  @Public() @Post('forgot-password') @HttpCode(200)
  forgot(@Body() dto: EmailDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Public() @Post('reset-password') @HttpCode(200)
  reset(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.password);
  }
}

@ApiTags('Профіль')
@ApiBearerAuth()
@Controller('me')
export class ProfileController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  me(@CurrentUser() u: AuthUser) {
    return this.auth.me(u.id);
  }

  /** зміна нікнейму, мови, часового поясу і сповіщень */
  @Patch()
  async update(@CurrentUser() u: AuthUser, @Body() dto: UpdateProfileDto) {
    if (dto.nickname) {
      const taken = await this.prisma.user.findFirst({
        where: { nickname: { equals: dto.nickname, mode: 'insensitive' }, NOT: { id: u.id } },
      });
      if (taken) throw new ConflictException('NICKNAME_TAKEN');
    }
    if (dto.timezone && !isValidTimezone(dto.timezone)) {
      throw new BadRequestException('TIMEZONE_INVALID');
    }
    await this.prisma.user.update({ where: { id: u.id }, data: dto });
    return this.auth.me(u.id);
  }

  /** зміна пароля, решта сесій завершуються */
  @Post('password') @HttpCode(200)
  async changePassword(@CurrentUser() u: AuthUser, @Body() dto: ChangePasswordDto) {
    await assertPassword(this.prisma, u.id, dto.currentPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: u.id },
        data: { passwordHash: await hashPassword(dto.newPassword) },
      }),
      this.prisma.session.updateMany({
        where: { userId: u.id, revokedAt: null, NOT: { id: u.sessionId } },
        data: { revokedAt: new Date() },
      }),
    ]);
    return { ok: true };
  }

  /** активні сесії (пристрої), поточна позначена */
  @Get('sessions')
  async sessions(@CurrentUser() u: AuthUser) {
    const list = await this.prisma.session.findMany({
      where: { userId: u.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { id: true, ip: true, userAgent: true, createdAt: true, lastUsedAt: true },
    });
    return list.map((s) => ({ ...s, current: s.id === u.sessionId }));
  }

  @Delete('sessions/:id')
  async revoke(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.prisma.session.updateMany({
      where: { id, userId: u.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { ok: true };
  }

  /** завершити всі сесії, крім поточної */
  @Post('sessions/revoke-others') @HttpCode(200)
  async revokeOthers(@CurrentUser() u: AuthUser) {
    await this.prisma.session.updateMany({
      where: { userId: u.id, revokedAt: null, NOT: { id: u.sessionId } },
      data: { revokedAt: new Date() },
    });
    return { ok: true };
  }
}

function isValidTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

@Module({
  controllers: [AuthController, ProfileController],
  providers: [AuthService],
})
export class AuthModule {}
