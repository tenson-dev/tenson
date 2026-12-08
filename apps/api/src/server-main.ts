import { serve } from "@hono/node-server";
import { createAuth } from "@workspace/auth/server";

import { createAppWithRuntime } from "./app";
import { loadAndParseApiEnv } from "./env";
import { createBackingStores, installGracefulShutdown } from "./lib/bootstrap";
import { configureLogger, logger } from "./lib/logger";
import { closeApiSentry } from "./lib/sentry";
import { shutdownActiveTelemetry } from "./lib/telemetry";
import { createS3ObjectStorageClient } from "./modules/storage";

const env = loadAndParseApiEnv();
configureLogger({
  level: env.LOG_LEVEL,
  serviceName: env.OTEL_SERVICE_NAME,
});

const stores = createBackingStores({
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
  slowQueryThresholdMs: env.SLOW_SQL_THRESHOLD_MS,
});

const auth = createAuth({
  db: stores.db,
  redis: stores.redis,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  trustedOrigins: Array.from(new Set([env.APP_URL, env.BETTER_AUTH_URL])),
  ...(env.trustedProxies ? { trustedProxies: env.trustedProxies } : {}),
  captcha: env.captcha.server,
});

const objectStorage = createS3ObjectStorageClient(env.storage);

const { app, runtime, markDraining, close } = createAppWithRuntime({
  pool: stores.pool,
  db: stores.db,
  redis: stores.redis,
  auth,
  captchaPublicConfig: env.captcha.publicConfig,
  fieldCryptoKeyRing: env.fieldCryptoKeyRing,
  syncExportMaxRows: env.SYNC_EXPORT_MAX_ROWS,
  objectStorage,
  ...(env.trustedProxies ? { trustedProxies: env.trustedProxies } : {}),
});

await runtime.startWorkers(env, {
  logPrefix: "[api:jobs]",
  enableExports: true,
});

const server = serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    logger.info(
      { port: info.port, url: `http://localhost:${info.port}` },
      `api listening on http://localhost:${info.port}`,
    );
  },
);

installGracefulShutdown({
  markDraining,
  drainDelayMs: env.SHUTDOWN_DRAIN_DELAY_MS,
  shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  server,
  // Notify & drain active SSE HTTP streams so `server.close()` completes without closing Redis Pub/Sub early;
  // in-flight Export Jobs can still publish final `export.completed` events before `close()` runs.
  drainConnections: () => runtime.eventHub.drainStreams(),
  closeRuntime: close,
  flushTelemetry: async () => {
    await Promise.allSettled([shutdownActiveTelemetry(), closeApiSentry()]);
  },
  closeStores: stores.close,
  logPrefix: "[api]",
});
