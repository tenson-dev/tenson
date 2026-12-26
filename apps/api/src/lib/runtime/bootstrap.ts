import { setTimeout as delay } from "node:timers/promises";

import {
  type CreateDbPoolConfig,
  createDb,
  createDbPool,
  type Database,
  type DbPool,
  setInvalidLtreePathLogger,
  type SlowQueryEvent,
} from "@tenson/db";
import type { Redis } from "ioredis";
import type { Logger } from "pino";

import type { ApiEnv } from "../../env";
import type { JobsModule } from "../../modules/jobs";
import type { JobFinalFailureCallback, ScheduledJobsWorkerHandle } from "../../modules/jobs/worker";
import { createSlowQueryHandler, logger } from "../infra/observability";
import { createRedisClient } from "../redis/client";

export type DbPoolSlowQueryHandler = (event: SlowQueryEvent) => void;

export function warnOnProductionHttp(env: Pick<ApiEnv, "NODE_ENV" | "APP_URL">) {
  // Cookie protection follows the public origin, even when a proxy terminates TLS.
  if (env.NODE_ENV === "production" && new URL(env.APP_URL).protocol === "http:") {
    logger.warn(
      { scope: "api:startup", event: "insecure_session_cookie", secure: false },
      "APP_URL uses plain HTTP in production. The __Host- cookie prefix and Secure cookie attribute are disabled. Use HTTPS for public deployments.",
    );
  }
}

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
  dbPool?: CreateDbPoolConfig;
  slowQueryThresholdMs?: number;
  onSlowQuery?: DbPoolSlowQueryHandler;
  logger?: Logger;
}): BackingStores {
  const log = config.logger ?? logger;
  setInvalidLtreePathLogger((event) => {
    log.warn(
      { scope: "db:data-scope", ...event },
      "Rejected malformed Department ltree path; failing closed",
    );
  });
  const onSlowQuery: DbPoolSlowQueryHandler | undefined =
    config.onSlowQuery ??
    (config.slowQueryThresholdMs !== undefined ? createSlowQueryHandler(log) : undefined);

  const pool = createDbPool(config.databaseUrl, {
    ...config.dbPool,
    onPoolError:
      config.dbPool?.onPoolError ??
      ((error) => {
        log.error({ scope: "db:pool", err: error }, "Unexpected idle PostgreSQL client error");
      }),
    ...(config.slowQueryThresholdMs !== undefined
      ? {
          slowQueryThresholdMs: config.slowQueryThresholdMs,
          onSlowQuery,
        }
      : {}),
  });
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
  onFinalFailure: JobFinalFailureCallback,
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

  try {
    const recovered = await jobsModule.recoverStaleJobLogs();
    if (recovered.recoveredCount > 0) {
      logger.warn(
        { scope: logPrefix, recoveredCount: recovered.recoveredCount },
        `${logPrefix} recovered ${recovered.recoveredCount} stale running Job Log(s) on startup`,
      );
    }
  } catch (error) {
    logger.error(
      { scope: logPrefix, err: error },
      `${logPrefix} failed to recover stale Job Logs on startup`,
    );
  }

  const workerHandle = jobsModule.startWorker({
    onFinalFailure,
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
  /** Runs before the drain delay so readiness probes can remove the node from traffic. */
  markDraining?: () => void;
  /** Optional delay (ms) after marking draining before stopping HTTP listener so probes see 503. */
  drainDelayMs?: number;
  /** Optional HTTP server stopped before draining runtime so no new requests enter. */
  server?: CloseableHttpServer;
  /**
   * Stop admitting and drain long-lived streams before `server.close()` waits for responses.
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

/**
 * Installs idempotent SIGTERM/SIGINT graceful shutdown handlers enforcing canonical teardown order:
 * 1. Mark health probe `draining` (503) and wait optional `drainDelayMs`
 * 2. Begin draining long-lived streams (`drainConnections`, e.g. SSE `server.shutdown`)
 * 3. Immediately stop accepting new HTTP connections (`server.close`)
 * 4. Await both stream cleanup and in-flight HTTP responses
 * 5. Drain runtime handles (BullMQ Export/Scheduled workers, eventHub Pub/Sub, object storage)
 * 6. Flush telemetry buffers (OpenTelemetry, Sentry, structured logs)
 * 7. Quit Redis & end PostgreSQL pool
 * 8. Exit process cleanly with code 0 (or force-exit 1 with stage diagnostics if global watchdog expires)
 */
export interface ProcessCrashHandlerOptions {
  readonly logPrefix?: string;
  readonly onFatal: (error: unknown, origin: "unhandledRejection" | "uncaughtException") => void;
  readonly processTarget?: Pick<NodeJS.Process, "on" | "off">;
}

/**
 * Installs process-level `unhandledRejection` and `uncaughtException` guards so crashes are
 * always logged structurally and routed into graceful shutdown (even when Sentry is disabled).
 */
export function installProcessCrashHandlers(options: ProcessCrashHandlerOptions): {
  uninstall: () => void;
} {
  const target = options.processTarget ?? process;
  const prefix = options.logPrefix ?? "[process]";
  let handled = false;

  const handleFatal = (
    error: unknown,
    origin: "unhandledRejection" | "uncaughtException",
  ): void => {
    logger.fatal({ scope: prefix, origin, err: error }, `${prefix} fatal ${origin}`);
    logger.flush();
    if (handled) return;
    handled = true;
    options.onFatal(error, origin);
  };

  const onUnhandledRejection = (reason: unknown) => {
    handleFatal(reason, "unhandledRejection");
  };

  const onUncaughtException = (error: Error) => {
    handleFatal(error, "uncaughtException");
  };

  target.on("unhandledRejection", onUnhandledRejection);
  target.on("uncaughtException", onUncaughtException);

  return {
    uninstall() {
      target.off("unhandledRejection", onUnhandledRejection);
      target.off("uncaughtException", onUncaughtException);
    },
  };
}

export function installGracefulShutdown(options: GracefulShutdownOptions): {
  shutdown: (exitCode?: number) => Promise<void>;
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

  const shutdown = (exitCode = 0): Promise<void> => {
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
            await delay(preCloseDelayMs, undefined, { ref: false });
          }

          currentStage = "drain_connections";
          const streams = options.drainConnections?.().catch((error) => {
            logger.error(
              { scope: prefix, err: error },
              `${prefix} error draining active connections`,
            );
          });
          // Stop admission immediately; a slow provider must not extend the HTTP admission window.
          const http =
            options.server &&
            closeHttpServer(
              options.server,
              options.serverCloseTimeoutMs ?? DEFAULT_SERVER_CLOSE_TIMEOUT_MS,
            );
          await streams;
          currentStage = "close_http_server";
          await http;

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
          exitOnce(exitCode);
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
