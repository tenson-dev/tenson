import { setTimeout as delay } from "node:timers/promises";

import { type HealthCheckResult, measureHealthCheck } from "@workspace/shared";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

import * as schema from "./schema/index";

export {
  type CreateDbPoolConfig,
  createDbPool,
  type DbPool,
  type DbSslMode,
  type DbSslOptions,
  DEFAULT_DB_CONNECTION_TIMEOUT_MS,
  DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  DEFAULT_DB_IDLE_TIMEOUT_MS,
  DEFAULT_DB_LOCK_TIMEOUT_MS,
  DEFAULT_DB_POOL_MAX,
  DEFAULT_DB_STATEMENT_TIMEOUT_MS,
  DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
  parseDbBooleanEnv,
  parseDbSslEnv,
  resolveDbConnectionTls,
  resolveDbSslConfig,
  type ResolvedDbConnectionTls,
  type SlowQueryEvent,
  truncateSqlForLog,
} from "./pool";

export type DatabaseHealthResult = HealthCheckResult;

const HEALTH_CHECK_TIMEOUT_MS = 3_000;
const RETRYABLE_PG_ERROR_CODES = new Set(["40001", "40P01"]);

export interface DatabaseRetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly onRetry?: (error: Error, attempt: number, delayMs: number) => void;
}

export function createDb(pool: Pool) {
  return drizzle(pool, { schema });
}

export type Database = ReturnType<typeof createDb>;
export type DatabaseTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbClient = Database | DatabaseTransaction;

function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { code?: unknown; cause?: unknown };
  if (typeof candidate.code === "string") return candidate.code;
  if (candidate.cause) return extractPgErrorCode(candidate.cause);
  return undefined;
}

export function isRetryableDatabaseError(error: unknown): boolean {
  const code = extractPgErrorCode(error);
  return code !== undefined && RETRYABLE_PG_ERROR_CODES.has(code);
}

/**
 * Retries transient PostgreSQL serialization (`40001`) and deadlock (`40P01`) failures with
 * bounded jittered exponential backoff. Callers must ensure `fn` is safe to re-execute.
 */
export async function withDatabaseRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: DatabaseRetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? 25);

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt >= maxAttempts || !isRetryableDatabaseError(error)) {
        throw error;
      }
      const jitter = Math.floor(Math.random() * baseDelayMs);
      const waitMs = baseDelayMs * 2 ** (attempt - 1) + jitter;
      options.onRetry?.(error instanceof Error ? error : new Error(String(error)), attempt, waitMs);
      await delay(waitMs);
    }
  }
}

export function checkDatabaseHealth(
  pool: Pool,
  timeoutMs = HEALTH_CHECK_TIMEOUT_MS,
): Promise<DatabaseHealthResult> {
  return measureHealthCheck(async () => {
    const client = await pool.connect();
    const deadline = Promise.withResolvers<never>();
    const timeout = setTimeout(
      () => deadline.reject(new Error("PostgreSQL probe timed out")),
      Math.max(100, Math.trunc(timeoutMs)),
    );
    try {
      await Promise.race([client.query("SELECT 1"), deadline.promise]);
    } catch (error) {
      // A client-side deadline must discard the socket so the next probe can reconnect.
      client.release(true);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    client.release();
  });
}
