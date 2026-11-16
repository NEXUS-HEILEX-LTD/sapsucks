# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:22.18.0-alpine3.22
ARG PNPM_VERSION=11.19.0

# Shared by the build stages and the runtime image. Prisma (CLI and Client) picks its
# engine by probing for OpenSSL: on musl it looks for libssl only in /lib, then runs
# `openssl version`. Alpine 3.22 keeps libssl in /usr/lib and has no openssl CLI, so
# without this Prisma assumes openssl-1.1.x and fails to load libssl.so.1.1.
# Prisma 6.1+ also searches /usr/lib, so this can go once Prisma is upgraded.
FROM ${NODE_IMAGE} AS os
RUN apk add --no-cache openssl

FROM os AS base
ARG PNPM_VERSION
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare "pnpm@${PNPM_VERSION}" --activate
WORKDIR /app

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# --no-side-effects-cache: pnpm keys cached install-script results by OS, CPU and Node
# version only, so a cache mount reused across images (for example from before OpenSSL
# was added above) would restore Prisma engines built for another libssl and skip the
# postinstall that fetches the right ones.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    pnpm install --frozen-lockfile --no-side-effects-cache

FROM base AS builder
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN mkdir -p public
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm db:generate
RUN pnpm build

# Run this target once as a deployment job before starting the application.
FROM dependencies AS migration
ENV NODE_ENV=production
COPY prisma ./prisma
CMD ["pnpm", "db:migrate:deploy"]

FROM os AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8877 \
    HOSTNAME=0.0.0.0
WORKDIR /app

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 --ingroup nodejs nextjs

COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 8877

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1

CMD ["node", "server.js"]
