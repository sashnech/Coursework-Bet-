import { BadRequestException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaService } from './prisma.service';

/** паролі зберігаємо лише як bcrypt-хеш (12 раундів) */
export const hashPassword = (password: string) => bcrypt.hash(password, 12);

export const comparePassword = (password: string, hash: string) =>
  bcrypt.compare(password, hash);

/** пароль: від 8 символів, хоча б одна літера й цифра */
export const PASSWORD_RE = /^(?=.*[A-Za-zА-Яа-яІіЇїЄєҐґ])(?=.*\d).{8,72}$/;

/** підтвердження дії паролем (тайм-аут, самовиключення, зміна пароля) */
export async function assertPassword(prisma: PrismaService, userId: string, password: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!password || !(await comparePassword(password, u.passwordHash))) {
    throw new BadRequestException('WRONG_PASSWORD');
  }
}
