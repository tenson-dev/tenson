# syntax=docker/dockerfile:1.7.1

FROM node:24.24.0-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV LEFTHOOK="0"
RUN npm install -g pnpm@11.25.0

FROM base AS pruner
WORKDIR /app
RUN npm install -g turbo@2.11.13
COPY . .
RUN turbo prune api --docker

FROM base AS builder
WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
# The commit-specific release must only affect compilation, so the install layer is reusable.
ARG SENTRY_RELEASE=""
RUN pnpm --filter @workspace/shared build \
  && pnpm --filter @workspace/db build \
  && pnpm --filter @workspace/metering build \
  && pnpm --filter @workspace/agent build \
  && rm -r packages/agent/dist/testing \
  && pnpm --filter api build \
  && if [ -n "$SENTRY_RELEASE" ]; then pnpm exec sentry-cli sourcemaps inject apps/api/dist; fi

FROM base AS prod-deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:24.24.0-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV API_PORT=3001

RUN apk upgrade --no-cache \
  && apk add --no-cache ffmpeg \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
  && addgroup -S -g 1001 nodejs \
  && adduser -S -u 1001 -G nodejs appuser

COPY --from=prod-deps --chown=appuser:nodejs /app/package.json ./package.json
COPY --from=prod-deps --chown=appuser:nodejs /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=prod-deps --chown=appuser:nodejs /app/node_modules ./node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/agent/node_modules ./packages/agent/node_modules
COPY --from=builder --chown=appuser:nodejs /app/packages/agent/package.json ./packages/agent/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/agent/dist ./packages/agent/dist
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/metering/node_modules ./packages/metering/node_modules
COPY --from=builder --chown=appuser:nodejs /app/packages/metering/package.json ./packages/metering/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/metering/dist ./packages/metering/dist
COPY --from=prod-deps --chown=appuser:nodejs /app/apps/api/node_modules ./apps/api/node_modules

COPY --from=builder --chown=appuser:nodejs /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=appuser:nodejs /app/packages/db/package.json ./packages/db/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/db/dist ./packages/db/dist
COPY --from=builder --chown=appuser:nodejs /app/packages/db/drizzle ./packages/db/drizzle
COPY --from=builder --chown=appuser:nodejs /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=appuser:nodejs /app/apps/api/dist ./apps/api/dist

USER appuser
RUN test -s packages/agent/dist/skills/dept-audit-export/SKILL.md \
  && cd apps/api \
  && node --conditions=production --input-type=module -e 'await import("@workspace/agent/server"); await import("@workspace/metering")'
EXPOSE 3001

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || '3001') + '/livez').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Standalone pre-deploy migration command (never executed automatically on API boot):
#   docker compose --env-file .env.production -f docker-compose.prod.yml run --rm migrate
# or:
#   node --conditions=production --enable-source-maps packages/db/dist/migrate-cli.js
CMD ["node", "--conditions=production", "--enable-source-maps", "apps/api/dist/index.js"]
