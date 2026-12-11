import { Prisma } from '@prisma/client';

/**
 * хелпери для грошей і коефіцієнтів.
 * усе з VC рахуємо через Prisma.Decimal, щоб не ловити похибки float
 */
export const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export const ZERO = D(0);

/** округлення до копійок, звичайне до найближчого (банківське тут не треба) */
export const money = (v: Prisma.Decimal.Value) =>
  D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

/** переводить Decimal у number для відповіді API (там максимум 2 знаки після коми) */
export const num = (v: Prisma.Decimal | null | undefined): number | null =>
  v == null ? null : Number(v);
