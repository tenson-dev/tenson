import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync } from "node:fs";
import type { ConnectionOptions as TlsConnectionOptions } from "node:tls";

import { Pool, type PoolClient, type PoolConfig } from "pg";

export type DbPool = Pool;

export const DEFAULT_DB_POOL_MAX = 10;
export const DEFAULT_DB_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_DB_CONNECTION_TIMEOUT_MS = 5_000;
export const DEFAULT_DB_STATEMENT_TIMEOUT_MS = 30_000;
export const DEFAULT_DB_LOCK_TIMEOUT_MS = 10_000;
export const DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;
export const DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH = 2_000;

export type DbSslMode = "disable" | "require" | "verify-full";

export interface DbSslOptions {
  readonly mode?: DbSslMode;
  readonly ca?: string;
  readonly rejectUnauthorized?: boolean;
}

export interface SlowQueryEvent {
  readonly durationMs: number;
  readonly thresholdMs: number;
  readonly sql: string;
}

export interface CreateDbPoolConfig extends Omit<PoolConfig, "connectionString"> {
  readonly slowQueryThresholdMs?: number;
  readonly maxSlowQuerySqlLength?: number;
  readonly onSlowQuery?: (event: SlowQueryEvent) => void;
  readonly onPoolError?: (error: Error) => void;
}

const poolQueryScope = new AsyncLocalStorage<boolean>();
const instrumentedClients = new WeakSet<object>();

export function resolveDbSslConfig(
  options: DbSslOptions | undefined,
): false | TlsConnectionOptions | undefined {
  if (!options) return undefined;
  const mode = options.mode;
  const caRaw = options.ca?.trim();
  const hasCa = Boolean(caRaw);

  if (mode === "disable") {
    return false;
  }

  if (!mode && !hasCa && options.rejectUnauthorized === undefined) {
    return undefined;
  }

  let ca: string | undefined;
  if (caRaw) {
    ca = caRaw.includes("-----BEGIN")
      ? caRaw.replaceAll("\\n", "\n")
      : existsSync(caRaw)
        ? readFileSync(caRaw, "utf8")
        : caRaw;
  }

  const rejectUnauthorized =
    options.rejectUnauthorized ?? (mode === "verify-full" || Boolean(ca) ? true : false);

  return {
    rejectUnauthorized,
    ...(ca ? { ca } : {}),
  };
}

export function truncateSqlForLog(
  sqlText: string,
  maxLength = DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
): string {
  if (maxLength <= 0 || sqlText.length <= maxLength) {
    return sqlText;
  }
  const omitted = sqlText.length - maxLength;
  return `${sqlText.slice(0, maxLength)}... [truncated ${omitted} chars]`;
}

function extractSqlText(firstArg: unknown, maxLength: number): string {
  let raw = "[unknown sql]";
  if (typeof firstArg === "string") {
    raw = firstArg;
  } else if (
    firstArg &&
    typeof firstArg === "object" &&
    "text" in firstArg &&
    typeof (firstArg as { text?: unknown }).text === "string"
  ) {
    raw = (firstArg as { text: string }).text;
  }
  return truncateSqlForLog(raw, maxLength);
}

function isSubmittable(arg: unknown): arg is {
  submit: unknown;
  once?: (event: string, listener: () => void) => unknown;
} {
  return (
    Boolean(arg) &&
    typeof arg === "object" &&
    typeof (arg as { submit?: unknown }).submit === "function"
  );
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return Boolean(value) && typeof (value as { then?: unknown }).then === "function";
}

function isEventEmitterLike(value: unknown): value is {
  once: (event: string, listener: () => void) => unknown;
} {
  return Boolean(value) && typeof (value as { once?: unknown }).once === "function";
}

function executeWithSlowQueryTiming(
  target: object,
  originalQuery: (...args: unknown[]) => unknown,
  args: unknown[],
  thresholdMs: number,
  maxSqlLength: number,
  onSlowQuery: (event: SlowQueryEvent) => void,
): unknown {
  const sql = extractSqlText(args[0], maxSqlLength);
  const startNs = process.hrtime.bigint();
  let reported = false;

  const reportIfSlow = () => {
    if (reported) return;
    reported = true;
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    if (durationMs >= thresholdMs) {
      try {
        onSlowQuery({
          durationMs: Math.round(durationMs * 100) / 100,
          thresholdMs,
          sql,
        });
      } catch {
        // Never disrupt DB queries if slow-query reporting throws.
      }
    }
  };

  const lastArg = args.at(-1);
  if (typeof lastArg === "function") {
    const callback = lastArg as (...cbArgs: unknown[]) => unknown;
    // A reused socket can complete this query in the context that opened the connection.
    const wrappedCallback = AsyncLocalStorage.bind(function wrappedQueryCallback(
      this: unknown,
      ...cbArgs: unknown[]
    ) {
      reportIfSlow();
      return callback.apply(this, cbArgs);
    });
    try {
      return originalQuery.apply(target, args.with(-1, wrappedCallback));
    } catch (error) {
      reportIfSlow();
      throw error;
    }
  }

  let result: unknown;
  try {
    result = originalQuery.apply(target, args);
  } catch (error) {
    reportIfSlow();
    throw error;
  }

  if (isSubmittable(args[0]) && isEventEmitterLike(result)) {
    const report = AsyncLocalStorage.bind(reportIfSlow);
    result.once("end", report);
    result.once("error", report);
    return result;
  }

  if (isPromiseLike(result)) {
    return result.then(
      (resolved) => {
        reportIfSlow();
        return resolved;
      },
      (error: unknown) => {
        reportIfSlow();
        throw error;
      },
    );
  }

  reportIfSlow();
  return result;
}

function instrumentPoolClient(
  client: PoolClient,
  thresholdMs: number,
  maxSqlLength: number,
  onSlowQuery: (event: SlowQueryEvent) => void,
): void {
  if (instrumentedClients.has(client)) {
    return;
  }
  instrumentedClients.add(client);

  const originalClientQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  (client as unknown as { query: (...args: unknown[]) => unknown }).query =
    function wrappedClientQuery(...args: unknown[]) {
      if (poolQueryScope.getStore() === true) {
        return originalClientQuery(...args);
      }
      return executeWithSlowQueryTiming(
        client,
        originalClientQuery,
        args,
        thresholdMs,
        maxSqlLength,
        onSlowQuery,
      );
    };
}

function attachSlowQueryHook(
  pool: Pool,
  thresholdMs: number,
  maxSqlLength: number,
  onSlowQuery: (event: SlowQueryEvent) => void,
): void {
  const originalPoolConnect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const originalPoolQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;

  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect =
    function wrappedPoolConnect(...args: unknown[]) {
      const callback =
        typeof args[0] === "function" ? (args[0] as (...cbArgs: unknown[]) => void) : null;
      if (callback) {
        const snapshot = AsyncLocalStorage.snapshot();
        return originalPoolConnect(
          (err: unknown, client: PoolClient | undefined, done: unknown) => {
            if (!err && client) {
              instrumentPoolClient(client, thresholdMs, maxSqlLength, onSlowQuery);
            }
            snapshot(() => callback(err, client, done));
          },
        );
      }

      const result = originalPoolConnect(...args);
      if (isPromiseLike(result)) {
        return result.then((client) => {
          if (client && typeof client === "object") {
            instrumentPoolClient(client as PoolClient, thresholdMs, maxSqlLength, onSlowQuery);
          }
          return client;
        });
      }
      return result;
    };

  // Suppress duplicate timing only while pg dispatches to its client. Queries started by
  // the caller's completion callback are independent and must be timed again.
  const dispatch = (...args: unknown[]) => poolQueryScope.run(true, originalPoolQuery, ...args);
  (pool as unknown as { query: (...args: unknown[]) => unknown }).query = function wrappedPoolQuery(
    ...args: unknown[]
  ) {
    return executeWithSlowQueryTiming(pool, dispatch, args, thresholdMs, maxSqlLength, onSlowQuery);
  };
}

function defaultPoolErrorHandler(error: Error): void {
  process.stderr.write(
    `${JSON.stringify({
      level: "error",
      scope: "db:pool",
      message: "Unexpected idle PostgreSQL client error",
      error: error.message,
      code: (error as { code?: string }).code,
    })}\n`,
  );
}

export function createDbPool(connectionString: string, config?: CreateDbPoolConfig): Pool {
  const {
    slowQueryThresholdMs,
    maxSlowQuerySqlLength = DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
    onSlowQuery,
    onPoolError,
    ...poolConfig
  } = config ?? {};
  const pool = new Pool({
    connectionString,
    max: DEFAULT_DB_POOL_MAX,
    idleTimeoutMillis: DEFAULT_DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DEFAULT_DB_CONNECTION_TIMEOUT_MS,
    statement_timeout: DEFAULT_DB_STATEMENT_TIMEOUT_MS,
    lock_timeout: DEFAULT_DB_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout: DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    ...poolConfig,
  });

  // Always attach an error listener so idle client disconnects (RDS failover, PgBouncer reset,
  // Neon scale-to-zero) are logged cleanly instead of crashing the Node.js process.
  const handlePoolError = onPoolError ?? defaultPoolErrorHandler;
  pool.on("error", (error) => {
    try {
      handlePoolError(error);
    } catch {
      // Never allow an error logger failure to bubble out of an EventEmitter listener.
    }
  });

  if (
    onSlowQuery &&
    typeof slowQueryThresholdMs === "number" &&
    Number.isFinite(slowQueryThresholdMs) &&
    slowQueryThresholdMs > 0
  ) {
    attachSlowQueryHook(pool, slowQueryThresholdMs, maxSlowQuerySqlLength, onSlowQuery);
  }

  return pool;
}
