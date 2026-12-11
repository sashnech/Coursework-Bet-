#!/bin/sh
# бекап БД: стиснутий SQL-дамп у /backups (у проєкті це backups/).
# копії, старші за BACKUP_KEEP_DAYS днів, видаляються.
# підключення через стандартні змінні PostgreSQL: PGHOST, PGUSER, PGPASSWORD, PGDATABASE
set -eu
# щоб помилка pg_dump у пайпі з gzip не губилась
set -o pipefail
KEEP="${BACKUP_KEEP_DAYS:-14}"
TS=$(date +%Y-%m-%d_%H-%M-%S)
FILE="/backups/${PGDATABASE}_${TS}.sql.gz"
mkdir -p /backups

# після рестарту Docker БД може ще підніматись, чекаємо до 2 хв
i=0
until pg_isready -q; do
  i=$((i + 1))
  if [ "$i" -ge 60 ]; then echo "[backup] $(date '+%F %T') ПОМИЛКА: БД недоступна" >&2; exit 1; fi
  sleep 2
done

if ! pg_dump --no-owner --clean --if-exists | gzip > "$FILE.tmp"; then
  rm -f "$FILE.tmp"
  echo "[backup] $(date '+%F %T') ПОМИЛКА: pg_dump завершився з помилкою, копію не збережено" >&2
  exit 1
fi
mv "$FILE.tmp" "$FILE"
find /backups -name "${PGDATABASE}_*.sql.gz" -type f -mtime +"$KEEP" -delete
echo "[backup] $(date '+%F %T') збережено $FILE ($(du -h "$FILE" | cut -f1))"
