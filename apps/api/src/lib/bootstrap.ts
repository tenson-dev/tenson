import { createDb, createDbPool, type Database, type DbPool } from "@workspace/db";
import type { Redis } from "ioredis";

import type { MailAlertEnv } from "../env";
import type { JobsModule } from "../modules/jobs";
import { createJobFailureAlertHandlerFromEnv } from "../modules/jobs/alerts";
import type { ScheduledJobsWorkerHandle } from "../modules/jobs/worker";
import { createRedisClient } from "./redis";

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
}): BackingStores {
  const pool = createDbPool(config.databaseUrl);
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
    console.info(
      `${logPrefix} reconciled ${reconciled.upsertedCount} enabled Scheduled Job(s), pruned ${reconciled.removedCount} stale scheduler(s)`,
    );
  } catch (error) {
    console.error(`${logPrefix} failed to reconcile Scheduled Jobs on startup`, error);
  }

  const workerHandle = jobsModule.startWorker({
    onFinalFailure: createJobFailureAlertHandlerFromEnv(env),
  });
  await workerHandle.waitUntilReady();
  return workerHandle;
}

const DEFAULT_SERVER_CLOSE_TIMEOUT_MS = 10_000;

export interface CloseableHttpServer {
  close: (callback?: (err?: Error) => void) => unknown;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
}

export interface GracefulShutdownOptions {
  /** Optional HTTP server stopped FIRST so no new requests enter while draining SSE/jobs. */
  server?: CloseableHttpServer;
  /**
   * Optional hook invoked immediately after `server.close()` starts (before awaiting it) to close
   * long-lived streaming connections such as SSE so `server.close()` cannot deadlock.
   */
  drainConnections?: () => Promise<void>;
  /** Drain runtime resources (SSE connections, BullMQ workers/queues). */
  closeRuntime: () => Promise<void>;
  /** Close backing stores (Redis, PostgreSQL pool) strictly LAST. */
  closeStores: () => Promise<void>;
  /** Process exit callback (defaults to `process.exit`). Injectable for deterministic tests. */
  exit?: (code: number) => void;
  /** Signal target (defaults to `process`). Injectable for deterministic tests. */
  signalTarget?: Pick<NodeJS.Process, "on" | "off">;
  /** Optional shutdown timeout in milliseconds before forcing remaining HTTP connections closed. */
  serverCloseTimeoutMs?: number;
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
 * 1. Stop accepting new HTTP connections (`server.close`)
 * 2. Terminate long-lived streaming connections (`drainConnections`, e.g. SSE) so `server.close` cannot hang
 * 3. Await in-flight HTTP responses to complete
 * 4. Drain runtime handles (`eventHub`, BullMQ workers & queues)
 * 5. Quit Redis & end PostgreSQL pool
 * 6. Exit process cleanly
 */
export function installGracefulShutdown(options: GracefulShutdownOptions): {
  shutdown: () => Promise<void>;
  uninstall: () => void;
} {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const signalTarget = options.signalTarget ?? process;
  let shutdownPromise: Promise<void> | null = null;

  const shutdown = (): Promise<void> => {
    if (!shutdownPromise) {
      shutdownPromise = (async () => {
        const prefix = options.logPrefix ?? "[shutdown]";
        if (options.logPrefix) {
          console.info(`${prefix} draining active work and shutting down...`);
        }
        const serverClosed = options.server
          ? closeHttpServer(
              options.server,
              options.serverCloseTimeoutMs ?? DEFAULT_SERVER_CLOSE_TIMEOUT_MS,
            )
          : null;
        if (options.drainConnections) {
          await options.drainConnections().catch((error) => {
            console.error(`${prefix} error draining active connections`, error);
          });
        }
        if (serverClosed) {
          await serverClosed;
        }
        await options.closeRuntime().catch((error) => {
          console.error(`${prefix} error closing runtime`, error);
        });
        await options.closeStores().catch((error) => {
          console.error(`${prefix} error closing backing stores`, error);
        });
        exit(0);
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
