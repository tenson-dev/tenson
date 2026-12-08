import { createDb, createDbPool, type Database, type DbPool } from "@workspace/db";
import { redactSensitiveText } from "@workspace/shared";
import type { Redis } from "ioredis";

import type { MailAlertEnv } from "../env";
import type { JobsModule } from "../modules/jobs";
import { createJobFailureAlertHandlerFromEnv } from "../modules/jobs/alerts";
import type { ScheduledJobsWorkerHandle } from "../modules/jobs/worker";
import { logger } from "./logger";
import { createRedisClient } from "./redis";

export type DbPoolSlowQueryHandler = NonNullable<
  NonNullable<Parameters<typeof createDbPool>[1]>["onSlowQuery"]
>;

export interface BackingStores {
  pool: DbPool;
  db: Database;
  redis: Redis;
  close: () => Promise<void>;
}

/**
 * Creates PostgreSQL pool, Drizzle instance, and Redis command client with a single
 * idempotent teardown helper shared across API, standalone Worker, and CLI seed entrypoints.
 */
export function createBackingStores(config: {
  databaseUrl: string;
  redisUrl: string;
  slowQueryThresholdMs?: number;
  onSlowQuery?: DbPoolSlowQueryHandler;
}): BackingStores {
  const onSlowQuery: DbPoolSlowQueryHandler | undefined =
    config.onSlowQuery ??
    (config.slowQueryThresholdMs !== undefined
      ? (event) => {
          logger.warn(
            {
              slowSql: true,
              durationMs: event.durationMs,
              thresholdMs: event.thresholdMs,
              statement: redactSensitiveText(event.sql),
            },
            "Slow SQL query detected",
          );
        }
      : undefined);

  const pool = createDbPool(
    config.databaseUrl,
    config.slowQueryThresholdMs !== undefined
      ? {
          slowQueryThresholdMs: config.slowQueryThresholdMs,
          onSlowQuery,
        }
      : undefined,
  );
  const db = createDb(pool);
  const redis = createRedisClient(config.redisUrl);

  let closed = false;
  return {
    pool,
    db,
    redis,
    async close() {
      if (closed) return;
      closed = true;
      await Promise.allSettled([redis.quit(), pool.end()]);
    },
  };
}

/**
 * Runs startup idempotent scheduler reconciliation (non-fatal on transient failure), starts the
 * BullMQ Worker wired with env-configured failure alerting, and awaits worker readiness before
 * returning so callers never race startup.
 */
export async function reconcileAndStartWorker(
  jobsModule: JobsModule,
  env: MailAlertEnv,
  options?: { logPrefix?: string },
): Promise<ScheduledJobsWorkerHandle> {
  const logPrefix = options?.logPrefix ?? "[jobs]";
  try {
    const reconciled = await jobsModule.reconcileSchedulers();
    logger.info(
      {
        scope: logPrefix,
        upsertedCount: reconciled.upsertedCount,
        removedCount: reconciled.removedCount,
      },
      `${logPrefix} reconciled ${reconciled.upsertedCount} enabled Scheduled Job(s), pruned ${reconciled.removedCount} stale scheduler(s)`,
    );
  } catch (error) {
    logger.error(
      { scope: logPrefix, err: error },
      `${logPrefix} failed to reconcile Scheduled Jobs on startup`,
    );
  }

  const workerHandle = jobsModule.startWorker({
    onFinalFailure: createJobFailureAlertHandlerFromEnv(env),
  });
  await workerHandle.waitUntilReady();
  return workerHandle;
}

const DEFAULT_SERVER_CLOSE_TIMEOUT_MS = 10_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 30_000;

export type GracefulShutdownStage =
  | "mark_draining"
  | "drain_delay"
  | "drain_connections"
  | "close_http_server"
  | "close_runtime"
  | "flush_telemetry"
  | "close_stores";

export interface CloseableHttpServer {
  close: (callback?: (err?: Error) => void) => unknown;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
}

export interface GracefulShutdownOptions {
  /** Optional hook invoked FIRST to switch `/api/health` into `draining` (503) for probe removal. */
  markDraining?: () => void;
  /** Optional delay (ms) after marking draining before stopping HTTP listener so probes see 503. */
  drainDelayMs?: number;
  /** Optional HTTP server stopped before draining runtime so no new requests enter. */
  server?: CloseableHttpServer;
  /**
   * Optional hook invoked immediately after `server.close()` starts (before awaiting it) to notify
   * and close long-lived streaming connections such as SSE so `server.close()` cannot deadlock.
   */
  drainConnections?: () => Promise<void>;
  /** Drain runtime resources (BullMQ Export/Scheduled workers, SSE hub, object storage). */
  closeRuntime: () => Promise<void>;
  /** Optional hook invoked after runtime drains to flush OpenTelemetry, Sentry, and log buffers. */
  flushTelemetry?: () => Promise<void>;
  /** Close backing stores (Redis, PostgreSQL pool) strictly LAST. */
  closeStores: () => Promise<void>;
  /** Process exit callback (defaults to `process.exit`). Injectable for deterministic tests. */
  exit?: (code: number) => void;
  /** Signal target (defaults to `process`). Injectable for deterministic tests. */
  signalTarget?: Pick<NodeJS.Process, "on" | "off">;
  /** Optional shutdown timeout in milliseconds before forcing remaining HTTP connections closed. */
  serverCloseTimeoutMs?: number;
  /** Hard total shutdown timeout in milliseconds; logs stage diagnostics and force-exits with 1. */
  shutdownTimeoutMs?: number;
  /** Optional shutdown log prefix. */
  logPrefix?: string;
}

function closeHttpServer(server: CloseableHttpServer, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, timeoutMs);
    timer.unref?.();

    try {
      server.close(() => {
        finish();
      });
      server.closeIdleConnections?.();
    } catch {
      finish();
    }
  });
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Installs idempotent SIGTERM/SIGINT graceful shutdown handlers enforcing canonical teardown order:
 * 1. Mark health probe `draining` (503) and wait optional `drainDelayMs`
 * 2. Stop accepting new HTTP connections (`server.close`)
 * 3. Notify & close long-lived streaming connections (`drainConnections`, e.g. SSE `server.shutdown`)
 * 4. Await in-flight HTTP responses to complete
 * 5. Drain runtime handles (BullMQ Export/Scheduled workers, eventHub Pub/Sub, object storage)
 * 6. Flush telemetry buffers (OpenTelemetry, Sentry, structured logs)
 * 7. Quit Redis & end PostgreSQL pool
 * 8. Exit process cleanly with code 0 (or force-exit 1 with stage diagnostics if global watchdog expires)
 */
export function installGracefulShutdown(options: GracefulShutdownOptions): {
  shutdown: () => Promise<void>;
  uninstall: () => void;
} {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const signalTarget = options.signalTarget ?? process;
  const totalTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  let shutdownPromise: Promise<void> | null = null;
  let exited = false;

  const exitOnce = (code: number) => {
    if (exited) return;
    exited = true;
    exit(code);
  };

  const shutdown = (): Promise<void> => {
    if (!shutdownPromise) {
      shutdownPromise = (async () => {
        const prefix = options.logPrefix ?? "[shutdown]";
        let currentStage: GracefulShutdownStage = "mark_draining";

        const watchdog =
          totalTimeoutMs > 0
            ? setTimeout(() => {
                logger.fatal(
                  { scope: prefix, stage: currentStage, timeoutMs: totalTimeoutMs },
                  `${prefix} graceful shutdown timed out; forcing exit`,
                );
                logger.flush();
                exitOnce(1);
              }, totalTimeoutMs)
            : null;
        watchdog?.unref?.();

        try {
          if (options.logPrefix) {
            logger.info({ scope: prefix }, `${prefix} draining active work and shutting down...`);
          }

          currentStage = "mark_draining";
          options.markDraining?.();

          const preCloseDelayMs = options.drainDelayMs ?? 0;
          if (preCloseDelayMs > 0) {
            currentStage = "drain_delay";
            await delayMs(preCloseDelayMs);
          }

          const serverClosed = options.server
            ? closeHttpServer(
                options.server,
                options.serverCloseTimeoutMs ?? DEFAULT_SERVER_CLOSE_TIMEOUT_MS,
              )
            : null;

          if (options.drainConnections) {
            currentStage = "drain_connections";
            await options.drainConnections().catch((error) => {
              logger.error(
                { scope: prefix, err: error },
                `${prefix} error draining active connections`,
              );
            });
          }

          if (serverClosed) {
            currentStage = "close_http_server";
            await serverClosed;
          }

          currentStage = "close_runtime";
          await options.closeRuntime().catch((error) => {
            logger.error({ scope: prefix, err: error }, `${prefix} error closing runtime`);
          });

          if (options.flushTelemetry) {
            currentStage = "flush_telemetry";
            await options.flushTelemetry().catch((error) => {
              logger.error({ scope: prefix, err: error }, `${prefix} error flushing telemetry`);
            });
          }

          currentStage = "close_stores";
          await options.closeStores().catch((error) => {
            logger.error({ scope: prefix, err: error }, `${prefix} error closing backing stores`);
          });

          if (watchdog) {
            clearTimeout(watchdog);
          }
          logger.flush();
          exitOnce(0);
        } finally {
          if (watchdog) {
            clearTimeout(watchdog);
          }
        }
      })();
    }
    return shutdownPromise;
  };

  const onSignal = () => {
    void shutdown();
  };

  signalTarget.on("SIGTERM", onSignal);
  signalTarget.on("SIGINT", onSignal);

  return {
    shutdown,
    uninstall() {
      signalTarget.off("SIGTERM", onSignal);
      signalTarget.off("SIGINT", onSignal);
    },
  };
}
