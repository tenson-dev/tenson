# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS base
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
ARG SENTRY_RELEASE=""
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
RUN pnpm --filter @workspace/shared build \
  && pnpm --filter @workspace/db build \
  && pnpm --filter @workspace/auth build \
  && pnpm --filter api build \
  && if [ -n "$SENTRY_RELEASE" ]; then pnpm exec sentry-cli sourcemaps inject apps/api/dist; fi

FROM base AS prod-deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV API_PORT=3001

RUN addgroup -S -g 1001 nodejs \
  && adduser -S -u 1001 -G nodejs appuser

COPY --from=prod-deps --chown=appuser:nodejs /app/package.json ./package.json
COPY --from=prod-deps --chown=appuser:nodejs /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=prod-deps --chown=appuser:nodejs /app/node_modules ./node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/auth/node_modules ./packages/auth/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/apps/api/node_modules ./apps/api/node_modules

COPY --from=builder --chown=appuser:nodejs /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=appuser:nodejs /app/packages/db/package.json ./packages/db/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/db/dist ./packages/db/dist
COPY --from=builder --chown=appuser:nodejs /app/packages/db/drizzle ./packages/db/drizzle
COPY --from=builder --chown=appuser:nodejs /app/packages/auth/package.json ./packages/auth/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/auth/dist ./packages/auth/dist
COPY --from=builder --chown=appuser:nodejs /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder --chown=appuser:nodejs /app/apps/api/dist ./apps/api/dist

USER appuser
EXPOSE 3001

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || '3001') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Standalone pre-deploy migration command (never executed automatically on API boot):
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm migrate
# or:
#   node --conditions=production --enable-source-maps packages/db/dist/migrate-cli.js
CMD ["node", "--conditions=production", "--enable-source-maps", "apps/api/dist/index.js"]
