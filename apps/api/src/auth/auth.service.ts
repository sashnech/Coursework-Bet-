import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { EmailTokenType, User } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../common/prisma.service';
import { MailService } from '../mail/mail.service';
import { SettingsService } from '../common/settings.service';
import { WalletService } from '../wallet/wallet.service';
import { hashPassword, comparePassword } from '../common/password';
import { AccessPayload } from '../common/auth.guard';
import { num } from '../common/money';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { LoginDto, RegisterDto } from './auth.dto';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const MIN_AGE = 21;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;

export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}

/**
 * автентифікація: реєстрація з перевіркою віку, підтвердження пошти, вхід з лімітом спроб,
 * сесії з refresh-токенами (у БД лише SHA-256) і відновлення пароля
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly settings: SettingsService,
    private readonly wallet: WalletService,
    private readonly rt: RealtimeGateway,
  ) {}

  // реєстрація

  /**
   * реєструє гравця й шле лист підтвердження, увійти можна лише після нього
   * @throws BadRequestException AGE_RESTRICTED, якщо менше 21 року
   * @throws ConflictException EMAIL_TAKEN / NICKNAME_TAKEN
   */
  async register(dto: RegisterDto) {
    const birth = new Date(dto.birthDate);
    if (Number.isNaN(birth.getTime())) throw new BadRequestException('BIRTHDATE_INVALID');
    if (ageOn(birth, new Date()) < MIN_AGE) throw new BadRequestException('AGE_RESTRICTED');

    const [byEmail, byNick] = await Promise.all([
      this.prisma.user.findUnique({ where: { email: dto.email } }),
      this.prisma.user.findFirst({
        where: { nickname: { equals: dto.nickname, mode: 'insensitive' } },
      }),
    ]);
    if (byEmail) throw new ConflictException('EMAIL_TAKEN');
    if (byNick) throw new ConflictException('NICKNAME_TAKEN');

    // акаунт, гаманець і порожні ліміти створюються разом
    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        nickname: dto.nickname,
        birthDate: birth,
        passwordHash: await hashPassword(dto.password),
        language: dto.language ?? 'uk',
        wallet: { create: {} },
        limits: { create: {} },
      },
    });
    await this.sendVerification(user);
    return { ok: true };
  }

  /** повторно шле лист підтвердження, не видаючи, чи існує акаунт */
  async resendVerification(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    // відповідь однакова, щоб не розкривати зареєстровані адреси
    if (user && !user.emailVerified) await this.sendVerification(user);
    return { ok: true };
  }

  private async sendVerification(user: User) {
    const token = await this.createEmailToken(user.id, 'VERIFY_EMAIL', 24 * 60);
    const link = `${this.webUrl}/verify-email?token=${token}`;
    await this.mail.send(user.email, user.language, { kind: 'verify', link });
  }

  /** підтвердження пошти активує акаунт і нараховує вітальний бонус */
  async verifyEmail(token: string) {
    const t = await this.useEmailToken(token, 'VERIFY_EMAIL');
    const s = await this.settings.get();
    await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.findUniqueOrThrow({ where: { id: t.userId } });
      if (u.emailVerified) return;
      await tx.user.update({ where: { id: u.id }, data: { emailVerified: true } });
      if (s.welcomeBonus > 0) {
        await this.wallet.apply(tx, u.id, s.welcomeBonus, 'WELCOME_BONUS');
      }
    });
    return { ok: true };
  }

  // вхід / вихід

  /**
   * вхід за email і паролем; після 5 невдалих спроб за 15 хв блок до кінця вікна
   * @returns access-токен (JWT), refresh-токен і дані користувача
   * @throws HttpException 429 TOO_MANY_ATTEMPTS з часом наступної спроби
   */
  async login(dto: LoginDto, client: ClientInfo) {
    const since = new Date(Date.now() - LOGIN_WINDOW_MS);
    const fails = await this.prisma.loginAttempt.findMany({
      where: { email: dto.email, success: false, createdAt: { gte: since } },
      orderBy: { createdAt: 'asc' },
    });
    if (fails.length >= LOGIN_MAX_FAILS) {
      const retryAt = new Date(fails[fails.length - LOGIN_MAX_FAILS].createdAt.getTime() + LOGIN_WINDOW_MS);
      throw new HttpException({ message: 'TOO_MANY_ATTEMPTS', retryAt }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    const ok = user && (await comparePassword(dto.password, user.passwordHash));
    await this.prisma.loginAttempt.create({
      data: { email: dto.email, success: !!ok, ip: client.ip },
    });
    if (!ok || !user) {
      throw new UnauthorizedException({
        message: 'INVALID_CREDENTIALS',
        attemptsLeft: Math.max(0, LOGIN_MAX_FAILS - fails.length - 1),
      });
    }
    if (!user.emailVerified) throw new ForbiddenException('EMAIL_NOT_VERIFIED');
    if (user.status === 'BLOCKED') throw new ForbiddenException('USER_BLOCKED');

    return this.issueTokens(user, client);
  }

  /**
   * refresh-токен має вигляд "<id сесії>.<секрет>", у БД лише SHA-256 секрету.
   * при оновленні токен ротується: старий більше не діє, видається новий
   */
  async refresh(refreshToken: string, client: ClientInfo) {
    const [sid, secret] = refreshToken.split('.');
    const session = sid
      ? await this.prisma.session.findUnique({ where: { id: sid }, include: { user: true } })
      : null;
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt < new Date() ||
      session.refreshHash !== sha256(secret ?? '') ||
      session.user.status !== 'ACTIVE'
    ) {
      throw new UnauthorizedException('REFRESH_INVALID');
    }
    const newSecret = randomBytes(32).toString('hex');
    await this.prisma.session.update({
      where: { id: session.id },
      data: {
        refreshHash: sha256(newSecret),
        lastUsedAt: new Date(),
        ip: client.ip ?? session.ip,
        userAgent: client.userAgent ?? session.userAgent,
      },
    });
    return {
      accessToken: await this.signAccess(session.user, session.id),
      refreshToken: `${session.id}.${newSecret}`,
    };
  }

  /** завершує сесію, її refresh-токен більше не приймається */
  async logout(sessionId: string) {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { ok: true };
  }

  // відновлення пароля

  async forgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user) {
      const token = await this.createEmailToken(user.id, 'RESET_PASSWORD', 30);
      const link = `${this.webUrl}/reset-password?token=${token}`;
      await this.mail.send(user.email, user.language, { kind: 'reset', link });
    }
    return { ok: true };
  }

  /** новий пароль, усі активні сесії завершуються */
  async resetPassword(token: string, password: string) {
    const t = await this.useEmailToken(token, 'RESET_PASSWORD');
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: t.userId },
        data: { passwordHash: await hashPassword(password) },
      }),
      this.prisma.session.updateMany({
        where: { userId: t.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    this.rt.disconnectUser(t.userId);
    return { ok: true };
  }

  // профіль

  /** профіль поточного користувача з балансом */
  async me(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { wallet: true, limits: true },
    });
    return {
      id: u.id,
      email: u.email,
      nickname: u.nickname,
      role: u.role,
      language: u.language,
      timezone: u.timezone,
      birthDate: u.birthDate,
      notifyEmail: u.notifyEmail,
      notifyBets: u.notifyBets,
      notifySupport: u.notifySupport,
      createdAt: u.createdAt,
      balance: num(u.wallet?.balance) ?? 0,
      sessionReminderMinutes: u.limits?.sessionReminderMinutes ?? null,
    };
  }

  // допоміжне

  private get webUrl() {
    return this.config.get('WEB_URL', 'http://localhost:5173');
  }

  private async issueTokens(user: User, client: ClientInfo) {
    const secret = randomBytes(32).toString('hex');
    const ttl = Number(this.config.get('JWT_REFRESH_TTL', 604800));
    const session = await this.prisma.session.create({
      data: {
        userId: user.id,
        refreshHash: sha256(secret),
        ip: client.ip,
        userAgent: client.userAgent?.slice(0, 300),
        expiresAt: new Date(Date.now() + ttl * 1000),
      },
    });
    return {
      accessToken: await this.signAccess(user, session.id),
      refreshToken: `${session.id}.${secret}`,
      user: await this.me(user.id),
    };
  }

  private signAccess(user: User, sid: string) {
    const payload: AccessPayload = { sub: user.id, role: user.role, sid };
    return this.jwt.signAsync(payload, {
      secret: this.config.getOrThrow('JWT_ACCESS_SECRET'),
      expiresIn: Number(this.config.get('JWT_ACCESS_TTL', 900)),
    });
  }

  private async createEmailToken(userId: string, type: EmailTokenType, minutes: number) {
    const token = randomBytes(32).toString('hex');
    // старі невикористані токени того ж типу анулюємо
    await this.prisma.emailToken.updateMany({
      where: { userId, type, usedAt: null },
      data: { usedAt: new Date() },
    });
    await this.prisma.emailToken.create({
      data: {
        userId,
        type,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + minutes * 60 * 1000),
      },
    });
    return token;
  }

  private async useEmailToken(token: string, type: EmailTokenType) {
    const t = await this.prisma.emailToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!t || t.type !== type) throw new BadRequestException('TOKEN_INVALID');
    if (t.usedAt) throw new BadRequestException('TOKEN_USED');
    if (t.expiresAt < new Date()) throw new BadRequestException('TOKEN_EXPIRED');
    await this.prisma.emailToken.update({ where: { id: t.id }, data: { usedAt: new Date() } });
    return t;
  }
}

/** скільки повних років на дату */
export function ageOn(birth: Date, now: Date) {
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const m = now.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birth.getUTCDate())) age--;
  return age;
}
