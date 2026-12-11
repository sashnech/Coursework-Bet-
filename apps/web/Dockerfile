# образ фронтенду: зібраний React-застосунок, який віддає nginx.
# nginx ще й проксює REST API і WebSocket та працює по HTTPS
# збірка: docker build -f apps/web/Dockerfile .

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --ignore-scripts
COPY apps/web apps/web
RUN npm run build -w apps/web

FROM nginx:1.27-alpine
# openssl потрібен для самопідписаного сертифіката, якщо свого нема
RUN apk add --no-cache openssl
COPY deploy/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY deploy/gen-cert.sh /docker-entrypoint.d/05-gen-cert.sh
RUN chmod +x /docker-entrypoint.d/05-gen-cert.sh
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80 443
