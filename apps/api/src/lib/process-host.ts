import { serve } from "@hono/node-server";

import { createAppWithRuntime } from "../app";
import {
  loadAndParseApiEnv,
  loadAndParseWorkerEnv,
  parseApiEnv,
  parseWorkerEnv,
  resolveFieldCryptoKeyRing,
} from "../env";
import type { ApiRateLimitConfig } from "../middlewares/rate-limit";
import { createRealtimeEventHub } from "../modules/events/hub";
import type { JobHandlerRegistry } from "../modules/jobs/registry";
import { createAuth } from "../modules/sessions/engine";
import { createPasswordRecoveryOptions } from "../modules/sessions/password-recovery";
import { createS3ObjectStorageClient } from "../modules/storage";
import { createBackgroundRuntime } from "./background-runtime";
import {
  type CloseableHttpServer,
  createBackingStores,
  installGracefulShutdown,
} from "./bootstrap";
import { createMailNotificationAdapterFromEnv } from "./mail";
import { configureLogger, logger, shutdownObservability } from "./observability";

export interface StartApiProcessOptions {
  readonly rawEnv?: NodeJS.ProcessEnv;
  readonly rateLimit?: ApiRateLimitConfig;
  readonly jobHandlerRegistry?: JobHandlerRegistry;
  readonly enableExports?: boolean;
  readonly logPrefix?: string;
  readonly onReady?: (info: { port: number; url: string }) => void;
  readonly signalTarget?: Pick<NodeJS.Process, "on" | "off">;
  readonly exit?: (code: number) => void;
}

export interface RunningApiProcess {
  readonly server: CloseableHttpServer;
  readonly shutdown: () => Promise<void>;
  readonly uninstall: () => void;
}

export interface StartWorkerProcessOptions {
  readonly rawEnv?: NodeJS.ProcessEnv;
  readonly logPrefix?: string;
  readonly signalTarget?: Pick<NodeJS.Process, "on" | "off">;
  readonly exit?: (code: number) => void;
}

export interface RunningWorkerProcess {
  readonly shutdown: () => Promise<void>;
  readonly uninstall: () => void;
}

/**
 * Boots the full standalone Hono API process (env, structured logger, PostgreSQL/Redis stores,
 * Better Auth, S3 object storage, BullMQ Export/Scheduled workers, HTTP listener) and wires the
 * canonical ordered graceful shutdown sequence (`503 draining` -> SSE drain -> HTTP close ->
 * worker drain -> Pub/Sub & storage close -> observability flush -> DB/Redis close -> watchdog).
 */
export async function startApiProcess(
  options: StartApiProcessOptions = {},
): Promise<RunningApiProcess> {
  const logPrefix = options.logPrefix ?? "[api]";
  const env = options.rawEnv ? parseApiEnv(options.rawEnv) : loadAndParseApiEnv();
  configureLogger({
    level: env.LOG_LEVEL,
    serviceName: env.OTEL_SERVICE_NAME,
  });

  const stores = createBackingStores({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    slowQueryThresholdMs: env.SLOW_SQL_THRESHOLD_MS,
  });

  const trustedOrigins = Array.from(new Set([env.APP_URL, env.BETTER_AUTH_URL]));
  const eventHub = createRealtimeEventHub({ redis: stores.redis });
  const auth = createAuth({
    db: stores.db,
    redis: stores.redis,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins,
    ...(env.trustedProxies ? { trustedProxies: env.trustedProxies } : {}),
    passwordRecovery: createPasswordRecoveryOptions({
      appUrl: env.APP_URL,
      mail: createMailNotificationAdapterFromEnv(env),
      eventHub,
    }),
  });

  const objectStorage = createS3ObjectStorageClient(env.storage);

  const { app, runtime, markDraining, close } = createAppWithRuntime({
    pool: stores.pool,
    db: stores.db,
    redis: stores.redis,
    auth,
    eventHub,
    rateLimit: options.rateLimit,
    trustedOrigins,
    captcha: env.captcha.server,
    captchaPublicConfig: env.captcha.publicConfig,
    fieldCryptoKeyRing: env.fieldCryptoKeyRing,
    syncExportMaxRows: env.SYNC_EXPORT_MAX_ROWS,
    defaultTimezone: env.APP_DEFAULT_TIMEZONE,
    objectStorage,
    ...(options.jobHandlerRegistry ? { jobHandlerRegistry: options.jobHandlerRegistry } : {}),
    ...(env.trustedProxies ? { trustedProxies: env.trustedProxies } : {}),
  });

  await runtime.startWorkers(env, {
    logPrefix: `${logPrefix}:jobs`,
    enableExports: options.enableExports ?? true,
  });

  const server = serve(
    {
      fetch: app.fetch,
      port: env.API_PORT,
    },
    (info) => {
      const url = `http://localhost:${info.port}`;
      logger.info({ scope: logPrefix, port: info.port, url }, `api listening on ${url}`);
      options.onReady?.({ port: info.port, url });
    },
  );

  const lifecycle = installGracefulShutdown({
    markDraining,
    drainDelayMs: env.SHUTDOWN_DRAIN_DELAY_MS,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    server,
    // Notify & drain active SSE HTTP streams so `server.close()` completes without closing Redis Pub/Sub early;
    // in-flight Export Jobs can still publish final `export.completed` events before `close()` runs.
    drainConnections: () => runtime.eventHub.drainStreams(),
    closeRuntime: close,
    flushTelemetry: () => shutdownObservability(),
    closeStores: stores.close,
    logPrefix,
    signalTarget: options.signalTarget,
    exit: options.exit,
  });

  return {
    server,
    shutdown: lifecycle.shutdown,
    uninstall: lifecycle.uninstall,
  };
}

/**
 * Boots the standalone BullMQ Worker process using the isolated Worker env profile and shares the
 * exact same ordered graceful shutdown and observability flush sequence as `startApiProcess`.
 */
export async function startWorkerProcess(
  options: StartWorkerProcessOptions = {},
): Promise<RunningWorkerProcess> {
  const logPrefix = options.logPrefix ?? "[worker]";
  const env = options.rawEnv ? parseWorkerEnv(options.rawEnv) : loadAndParseWorkerEnv();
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

  await background.startWorkers(env, { logPrefix });
  logger.info(
    { scope: logPrefix },
    `${logPrefix} Scheduled Jobs Worker ready and listening for jobs`,
  );

  const lifecycle = installGracefulShutdown({
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    closeRuntime: background.close,
    flushTelemetry: () => shutdownObservability(),
    closeStores: stores.close,
    logPrefix,
    signalTarget: options.signalTarget,
    exit: options.exit,
  });

  return {
    shutdown: lifecycle.shutdown,
    uninstall: lifecycle.uninstall,
  };
}
