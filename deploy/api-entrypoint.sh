#!/bin/sh
# старт API в контейнері: міграції → стартові дані (ідемпотентно) → сервер
set -e
echo "[api] застосування міграцій БД"
npx prisma migrate deploy
echo "[api] початкові дані (дисципліни, адміністратор)"
node dist-seed/seed.js
echo "[api] запуск сервера"
exec node dist/main
