#!/bin/sh
# якщо в /etc/nginx/certs нема сертифіката, робимо самопідписаний (для localhost).
# для довіреного поклади fullchain.pem і privkey.pem у deploy/certs
# (наприклад, з mkcert або Let's Encrypt)
set -e
DIR=/etc/nginx/certs
if [ ! -f "$DIR/fullchain.pem" ] || [ ! -f "$DIR/privkey.pem" ]; then
  echo "[cert] сертифікат не знайдено – створюю самопідписаний для ${SERVER_NAME:-localhost}"
  mkdir -p "$DIR"
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout "$DIR/privkey.pem" -out "$DIR/fullchain.pem" \
    -subj "/CN=${SERVER_NAME:-localhost}" \
    -addext "subjectAltName=DNS:${SERVER_NAME:-localhost},DNS:localhost,IP:127.0.0.1" 2>/dev/null
fi
