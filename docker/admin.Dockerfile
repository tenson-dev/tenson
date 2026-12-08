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
RUN turbo prune admin --docker

FROM base AS builder
WORKDIR /app
ARG VITE_TURNSTILE_SITE_KEY=""
ARG VITE_SENTRY_DSN=""
ARG VITE_SENTRY_ENVIRONMENT="production"
ARG VITE_SENTRY_RELEASE=""
ARG VITE_SENTRY_TRACES_SAMPLE_RATE="0"
ENV VITE_TURNSTILE_SITE_KEY=$VITE_TURNSTILE_SITE_KEY
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN
ENV VITE_SENTRY_ENVIRONMENT=$VITE_SENTRY_ENVIRONMENT
ENV VITE_SENTRY_RELEASE=$VITE_SENTRY_RELEASE
ENV VITE_SENTRY_TRACES_SAMPLE_RATE=$VITE_SENTRY_TRACES_SAMPLE_RATE

COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
RUN pnpm --filter @workspace/shared build \
  && pnpm --filter @workspace/auth build \
  && pnpm --filter admin build

FROM base AS prod-deps
WORKDIR /app
COPY --from=pruner /app/out/json/ .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

RUN addgroup -S -g 1001 nodejs \
  && adduser -S -u 1001 -G nodejs appuser

COPY --from=prod-deps --chown=appuser:nodejs /app/package.json ./package.json
COPY --from=prod-deps --chown=appuser:nodejs /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=prod-deps --chown=appuser:nodejs /app/node_modules ./node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/auth/node_modules ./packages/auth/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/api-client/node_modules ./packages/api-client/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/packages/ui/node_modules ./packages/ui/node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/apps/admin/node_modules ./apps/admin/node_modules

COPY --from=builder --chown=appuser:nodejs /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=appuser:nodejs /app/packages/auth/package.json ./packages/auth/package.json
COPY --from=builder --chown=appuser:nodejs /app/packages/auth/dist ./packages/auth/dist
COPY --from=builder --chown=appuser:nodejs /app/apps/admin/package.json ./apps/admin/package.json
COPY --from=builder --chown=appuser:nodejs /app/apps/admin/server.mjs ./apps/admin/server.mjs
COPY --from=builder --chown=appuser:nodejs /app/apps/admin/dist ./apps/admin/dist

# Ensure hidden client SourceMaps are never shipped inside the runtime image
RUN find ./apps/admin/dist/client -name '*.map' -delete

USER appuser
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || '3000') + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--conditions=production", "apps/admin/server.mjs"]
