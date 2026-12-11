import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { PrismaService } from './prisma.service';
import { AuthUser, IS_PUBLIC, ROLES } from './auth.decorators';

export interface AccessPayload {
  sub: string;
  role: Role;
  sid: string;
}

/**
 * глобальний guard: перевіряє JWT із заголовка Authorization: Bearer <token>.
 * ще дивиться, що сесія жива і користувача не заблоковано, тож блок від адміна
 * діє одразу, а не коли спливе токен.
 * маршрути з @Public() відкриті гостю, але якщо токен є, користувач теж підставляється
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * перевіряє JWT і роль для маршрутів з `@Auth()`/`@Roles()`;
   * публічні пропускає, але токен, якщо є, все одно розбирає
   */
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const targets = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, targets);
    const req = ctx.switchToHttp().getRequest();

    const header: string | undefined = req.headers['authorization'];
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    if (token) {
      const user = await this.verify(token);
      if (user) req.user = user;
      else if (!isPublic) throw new UnauthorizedException('TOKEN_INVALID');
    }
    if (isPublic) return true;
    if (!req.user) throw new UnauthorizedException('AUTH_REQUIRED');
    if (roles?.length && !roles.includes(req.user.role)) {
      throw new ForbiddenException('FORBIDDEN');
    }
    return true;
  }

  /** перевіряє токен і повертає користувача або null, ним користується і WebSocket-шлюз */
  async verify(token: string): Promise<AuthUser | null> {
    try {
      const p = await this.jwt.verifyAsync<AccessPayload>(token, {
        secret: this.config.getOrThrow('JWT_ACCESS_SECRET'),
      });
      const session = await this.prisma.session.findUnique({
        where: { id: p.sid },
        select: { revokedAt: true, user: { select: { status: true, role: true } } },
      });
      if (!session || session.revokedAt || session.user.status !== 'ACTIVE') {
        return null;
      }
      return { id: p.sub, role: session.user.role, sessionId: p.sid };
    } catch {
      return null;
    }
  }
}
