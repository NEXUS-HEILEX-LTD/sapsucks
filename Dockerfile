# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:22.24.0-alpine3.24
ARG PNPM_VERSION=11.19.0

FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare "pnpm@${PNPM_VERSION}" --activate
WORKDIR /app

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# --no-side-effects-cache: pnpm keys cached install-script results by OS, CPU and Node
# version only, so a cache mount shared with other images could restore Prisma engines
# built for another libssl and skip the postinstall that fetches the right ones.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    pnpm install --frozen-lockfile --no-side-effects-cache

FROM base AS builder
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
RUN mkdir -p public
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm db:generate
RUN pnpm build

# Run this target once as a deployment job before starting the application. It also runs the
# operator commands, such as "pnpm invite:create": the application image has no package manager.
FROM dependencies AS migration
ENV NODE_ENV=production
COPY prisma ./prisma
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm db:generate
COPY tsconfig.json ./
COPY src ./src
CMD ["pnpm", "db:migrate:deploy"]

FROM ${NODE_IMAGE} AS runner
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
