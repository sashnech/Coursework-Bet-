/**
 * стартові дані: дисципліни, адмін і тестовий гравець.
 * події й коефіцієнти сюди не входять, їх підтягує синхронізація після запуску.
 * запуск: npm run db:seed (з кореня)
 */
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

const SPORTS = [
  { code: 'football', name: 'Футбол', isEsport: false, sortOrder: 0 },
  { code: 'cs2', name: 'Counter-Strike 2', isEsport: true, sortOrder: 1 },
  { code: 'dota2', name: 'Dota 2', isEsport: true, sortOrder: 2 },
];

/** тестові акаунти для локальної розробки, не для проду */
const USERS = [
  { email: 'admin@bet.local', nickname: 'admin', password: 'Admin12345', role: 'ADMIN' as const, balance: 0 },
  { email: 'player@bet.local', nickname: 'player', password: 'Player12345', role: 'PLAYER' as const, balance: 1000 },
];

async function main() {
  for (const s of SPORTS) {
    await prisma.sport.upsert({ where: { code: s.code }, create: s, update: { name: s.name, sortOrder: s.sortOrder } });
  }

  // демо-акаунти з відомими паролями, лише для розробки (у docker SEED_DEMO_USERS=false)
  const users: Array<(typeof USERS)[number]> = process.env.SEED_DEMO_USERS === 'false' ? [] : [...USERS];
  // адмін розгортання: пошта й пароль беруться з env
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    users.push({
      email: process.env.ADMIN_EMAIL.toLowerCase(),
      nickname: process.env.ADMIN_NICKNAME ?? 'administrator',
      password: process.env.ADMIN_PASSWORD,
      role: 'ADMIN',
      balance: 0,
    });
  }

  for (const u of users) {
    const exists = await prisma.user.findUnique({ where: { email: u.email } });
    if (exists) continue;
    const user = await prisma.user.create({
      data: {
        email: u.email,
        nickname: u.nickname,
        role: u.role,
        passwordHash: await bcrypt.hash(u.password, 12),
        birthDate: new Date('1995-05-15'),
        emailVerified: true,
        wallet: { create: { balance: u.balance } },
        limits: { create: {} },
      },
    });
    if (u.balance > 0) {
      await prisma.transaction.create({
        data: { userId: user.id, type: 'WELCOME_BONUS', amount: u.balance, balanceAfter: u.balance },
      });
    }
  }
  console.log(`Seed: дисципліни створені, користувачів перевірено: ${users.length}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
