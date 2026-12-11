# образ бекенду, збирається з кореня репо (npm workspaces)
# збірка: docker build -f apps/api/Dockerfile .

FROM node:22-alpine AS base
# openssl потрібен prisma
RUN apk add --no-cache openssl
WORKDIR /app

# збірка з dev-залежностями
FROM base AS build
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/api/prisma apps/api/prisma
RUN npm ci --workspace apps/api --include-workspace-root
COPY apps/api apps/api
RUN npm run build -w apps/api \
 && npx tsc apps/api/prisma/seed.ts --outDir apps/api/dist-seed --module commonjs --target es2023 \
      --esModuleInterop --skipLibCheck --types node

# лише залежності для роботи, без dev
FROM base AS deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/api/prisma apps/api/prisma
RUN npm ci --workspace apps/api --omit=dev && npm cache clean --force

# фінальний образ
FROM base
ENV NODE_ENV=production
COPY --from=deps /app /app
COPY --from=build /app/apps/api/dist /app/apps/api/dist
COPY --from=build /app/apps/api/dist-seed /app/apps/api/dist-seed
COPY deploy/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
WORKDIR /app/apps/api
# процес працює не від root
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/api/sports > /dev/null || exit 1
ENTRYPOINT ["sh", "/usr/local/bin/api-entrypoint.sh"]
