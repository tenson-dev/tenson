import { serve } from "@hono/node-server";
import { createAuth } from "@workspace/auth/server";
import { z } from "zod";

import { createAppWithRuntime } from "../app";
import { loadAndParseApiEnv } from "../env";
import { createBackingStores, installGracefulShutdown } from "../lib/bootstrap";
import { configureLogger, logger } from "../lib/logger";
import { closeApiSentry } from "../lib/sentry";
import { shutdownActiveTelemetry } from "../lib/telemetry";
import { createBuiltinJobHandlerRegistry, defineJobHandler } from "../modules/jobs/registry";
import { createS3ObjectStorageClient } from "../modules/storage";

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
  captcha: null,
});

const objectStorage = createS3ObjectStorageClient(env.storage);

const jobHandlerRegistry = createBuiltinJobHandlerRegistry();
jobHandlerRegistry.register(
  defineJobHandler({
    handlerKey: "test.slow-shutdown-job",
    name: "Graceful Shutdown Test Job",
    description: "Deterministic slow job verifying BullMQ worker drains before SIGTERM exit",
    payloadSchema: z.object({
      delayMs: z.number().int().min(50).max(10_000).default(700),
    }),
    defaultPayload: { delayMs: 700 },
    payloadHint: '{"delayMs": 700}',
    async execute(payload) {
      process.stdout.write(`__SHUTDOWN_TEST_JOB_STARTED__\n`);
      await new Promise((resolve) => setTimeout(resolve, payload.delayMs));
      return { summary: "completed-during-shutdown" };
    },
  }),
);

const { app, runtime, markDraining, close } = createAppWithRuntime({
  pool: stores.pool,
  db: stores.db,
  redis: stores.redis,
  auth,
  captchaPublicConfig: { provider: "none", siteKey: null },
  fieldCryptoKeyRing: env.fieldCryptoKeyRing,
  objectStorage,
  jobHandlerRegistry,
});

await runtime.startWorkers(env, {
  logPrefix: "[shutdown-child]",
  enableExports: false,
});

const server = serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
  },
  (info) => {
    logger.info({ port: info.port }, "shutdown-child listening");
    process.stdout.write(`__SHUTDOWN_TEST_READY__:${info.port}\n`);
  },
);

installGracefulShutdown({
  markDraining,
  drainDelayMs: env.SHUTDOWN_DRAIN_DELAY_MS,
  shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  server,
  drainConnections: () => runtime.eventHub.drainStreams(),
  closeRuntime: close,
  flushTelemetry: async () => {
    await Promise.allSettled([shutdownActiveTelemetry(), closeApiSentry()]);
  },
  closeStores: stores.close,
  logPrefix: "[shutdown-child]",
});
