import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { Role } from '@prisma/client';

/** дані користувача, які guard кладе в запит після перевірки токена */
export interface AuthUser {
  id: string;
  role: Role;
  sessionId: string;
}

export const IS_PUBLIC = 'isPublic';
/** маршрут доступний без входу */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ROLES = 'roles';
/** маршрут лише для вказаних ролей */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

/** поточний користувач у параметрі обробника: `@CurrentUser() user: AuthUser` */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser | undefined =>
    ctx.switchToHttp().getRequest().user,
);
