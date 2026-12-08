import { loadAndParseWorkerEnv, resolveFieldCryptoKeyRing } from "./env";
import { createBackgroundRuntime } from "./lib/background-runtime";
import { createBackingStores, installGracefulShutdown } from "./lib/bootstrap";
import { configureLogger, logger } from "./lib/logger";
import { closeApiSentry } from "./lib/sentry";
import { shutdownActiveTelemetry } from "./lib/telemetry";
import { createS3ObjectStorageClient } from "./modules/storage";

/**
 * Standalone BullMQ Worker process entrypoint.
 * Shares the exact same `createBackgroundRuntime` composition root and graceful shutdown
 * sequence as `apps/api`, using the isolated Worker env profile (no HTTP Auth/Turnstile secrets
 * required; optional S3 and field-crypto keys enable async Export Jobs alongside Scheduled Jobs).
 */
const env = loadAndParseWorkerEnv();
configureLogger({
  level: env.LOG_LEVEL,
  serviceName: env.OTEL_SERVICE_NAME,
});

const stores = createBackingStores({
  databaseUrl: env.DATABASE_URL,
  redisUrl: env.REDIS_URL,
  slowQueryThresholdMs: env.SLOW_SQL_THRESHOLD_MS,
});

const objectStorage = env.storage ? createS3ObjectStorageClient(env.storage) : undefined;
const fieldCryptoKeyRing = resolveFieldCryptoKeyRing(env.fieldCryptoKeyRing, {
  // When S3 is not configured on a Scheduled-Jobs-only Worker, Export Jobs are disabled so a dev ring is never used.
  allowDevFallback: !env.storage,
});

const background = createBackgroundRuntime({
  db: stores.db,
  redis: stores.redis,
  fieldCryptoKeyRing,
  objectStorage,
});

await background.startWorkers(env, { logPrefix: "[worker]" });
logger.info({ scope: "[worker]" }, "[worker] Scheduled Jobs Worker ready and listening for jobs");

installGracefulShutdown({
  shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  closeRuntime: background.close,
  flushTelemetry: async () => {
    await Promise.allSettled([shutdownActiveTelemetry(), closeApiSentry()]);
  },
  closeStores: stores.close,
  logPrefix: "[worker]",
});
