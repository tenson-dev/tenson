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

export interface ResolvedDbConnectionTls {
  readonly connectionString: string;
  readonly ssl: false | TlsConnectionOptions | undefined;
}

export interface SlowQueryEvent {
  readonly durationMs: number;
  readonly thresholdMs: number;
  readonly sql: string;
}

export interface CreateDbPoolConfig extends Omit<PoolConfig, "connectionString"> {
  readonly sslOptions?: DbSslOptions;
  readonly slowQueryThresholdMs?: number;
  readonly maxSlowQuerySqlLength?: number;
  readonly onSlowQuery?: (event: SlowQueryEvent) => void;
  readonly onPoolError?: (error: Error) => void;
}

const poolQueryScope = new AsyncLocalStorage<boolean>();
const instrumentedClients = new WeakSet<object>();
const timeoutInitializedClients = new WeakSet<object>();
const timeoutWrappedClients = new WeakSet<object>();

const URL_SSL_PARAMS = ["ssl", "sslmode", "sslrootcert", "sslca", "uselibpqcompat"] as const;
const BEGIN_STATEMENT_RE = /^\s*begin\b/iu;
const SET_SESSION_TIMEOUTS_SQL =
  "SELECT set_config('statement_timeout', $1, $4), set_config('lock_timeout', $2, $4), set_config('idle_in_transaction_session_timeout', $3, $4)";

function readCaPem(caRaw: string): string {
  return caRaw.includes("-----BEGIN")
    ? caRaw.replaceAll("\\n", "\n")
    : existsSync(caRaw)
      ? readFileSync(caRaw, "utf8")
      : caRaw;
}

function stripUrlSslParams(connectionString: string): string {
  const parsed = URL.parse(connectionString);
  if (!parsed) return connectionString;
  let changed = false;
  for (const key of URL_SSL_PARAMS) {
    if (parsed.searchParams.has(key)) {
      parsed.searchParams.delete(key);
      changed = true;
    }
  }
  return changed ? parsed.href : connectionString;
}

export function resolveDbSslConfig(
  options: DbSslOptions | undefined,
): false | TlsConnectionOptions | undefined {
  if (!options) return undefined;
  const mode = options.mode;
  const caRaw = options.ca?.trim();
  const hasCa = Boolean(caRaw);

  if (mode === "disable") {
    if (hasCa || options.rejectUnauthorized === true) {
      throw new Error(
        "Conflicting database TLS configuration: DB_SSL_MODE=disable cannot be combined with DB_SSL_CA or DB_SSL_REJECT_UNAUTHORIZED=true",
      );
    }
    return false;
  }

  if (mode === "verify-full" && options.rejectUnauthorized === false) {
    throw new Error(
      "Conflicting database TLS configuration: DB_SSL_MODE=verify-full cannot be combined with DB_SSL_REJECT_UNAUTHORIZED=false",
    );
  }

  if (hasCa && options.rejectUnauthorized === false) {
    throw new Error(
      "Conflicting database TLS configuration: DB_SSL_CA cannot be combined with DB_SSL_REJECT_UNAUTHORIZED=false",
    );
  }

  if (!mode && !hasCa && options.rejectUnauthorized === undefined) {
    return undefined;
  }

  const ca = caRaw ? readCaPem(caRaw) : undefined;
  const rejectUnauthorized =
    options.rejectUnauthorized ?? (mode === "verify-full" || Boolean(ca) ? true : false);

  return {
    rejectUnauthorized,
    ...(ca ? { ca } : {}),
  };
}

/**
 * Unifies `DATABASE_URL` SSL query parameters and explicit `DB_SSL_*` environment options with
 * deterministic precedence:
 * 1. Contradictory enable/disable or verify-full/no-verify settings fail fast before connecting.
 * 2. Explicit `DB_SSL_*` options take precedence over URL TLS parameters, and URL SSL parameters
 *    are stripped whenever an explicit `ssl` object/boolean is resolved so `pg-connection-string`
 *    never silently overwrites `ssl.ca` or `ssl.rejectUnauthorized`.
 */
export function resolveDbConnectionTls(
  connectionString: string,
  options?: DbSslOptions,
): ResolvedDbConnectionTls {
  const parsed = URL.parse(connectionString);
  const urlSslMode = parsed?.searchParams.get("sslmode")?.trim().toLowerCase() || undefined;
  const urlSslParam = parsed?.searchParams.get("ssl")?.trim().toLowerCase() || undefined;
  const urlCaRaw =
    parsed?.searchParams.get("sslrootcert")?.trim() ||
    parsed?.searchParams.get("sslca")?.trim() ||
    undefined;

  const urlDisablesSsl = urlSslMode === "disable" || urlSslParam === "false" || urlSslParam === "0";
  const urlEnablesSsl =
    (urlSslMode !== undefined && urlSslMode !== "disable") ||
    urlSslParam === "true" ||
    urlSslParam === "1" ||
    Boolean(urlCaRaw);
  const urlVerifiesCert =
    urlSslMode === "verify-full" || urlSslMode === "verify-ca" || Boolean(urlCaRaw);

  const envMode = options?.mode;
  const envCaRaw = options?.ca?.trim() || undefined;
  const envRejectUnauthorized = options?.rejectUnauthorized;
  const hasEnvSsl =
    envMode !== undefined || envCaRaw !== undefined || envRejectUnauthorized !== undefined;

  if (envMode === "disable" && urlEnablesSsl) {
    throw new Error(
      `Conflicting database TLS configuration: DB_SSL_MODE=disable conflicts with DATABASE_URL TLS parameters (sslmode=${urlSslMode ?? "unset"}, ssl=${urlSslParam ?? "unset"})`,
    );
  }
  if (
    (envMode === "require" ||
      envMode === "verify-full" ||
      Boolean(envCaRaw) ||
      envRejectUnauthorized === true) &&
    urlDisablesSsl
  ) {
    throw new Error(
      "Conflicting database TLS configuration: DATABASE_URL disables SSL while DB_SSL_* enables TLS",
    );
  }
  if (envRejectUnauthorized === false && urlVerifiesCert) {
    throw new Error(
      `Conflicting database TLS configuration: DB_SSL_REJECT_UNAUTHORIZED=false conflicts with DATABASE_URL certificate verification (sslmode=${urlSslMode ?? "sslrootcert"})`,
    );
  }

  if (hasEnvSsl) {
    const resolvedSsl = resolveDbSslConfig({
      mode: envMode,
      ca: envCaRaw ?? urlCaRaw,
      rejectUnauthorized: envRejectUnauthorized,
    });
    return {
      connectionString: stripUrlSslParams(connectionString),
      ssl: resolvedSsl,
    };
  }

  if (urlDisablesSsl) {
    return {
      connectionString: stripUrlSslParams(connectionString),
      ssl: false,
    };
  }

  if (urlCaRaw) {
    return {
      connectionString: stripUrlSslParams(connectionString),
      ssl: {
        rejectUnauthorized: true,
        ca: readCaPem(urlCaRaw),
      },
    };
  }

  return {
    connectionString,
    ssl: undefined,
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

function normalizeTimeoutMs(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.trunc(parsed);
}

interface SessionTimeoutSettings {
  readonly statementTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly idleInTransactionTimeoutMs: number;
}

function isBeginStatement(firstArg: unknown): boolean {
  if (typeof firstArg === "string") {
    return BEGIN_STATEMENT_RE.test(firstArg);
  }
  if (
    firstArg &&
    typeof firstArg === "object" &&
    "text" in firstArg &&
    typeof (firstArg as { text?: unknown }).text === "string"
  ) {
    return BEGIN_STATEMENT_RE.test((firstArg as { text: string }).text);
  }
  return false;
}

function attachClientTransactionTimeouts(
  client: PoolClient,
  rawQuery: (...args: unknown[]) => unknown,
  timeouts: SessionTimeoutSettings,
): void {
  if (timeoutWrappedClients.has(client)) {
    return;
  }
  timeoutWrappedClients.add(client);

  const localParams = [
    String(timeouts.statementTimeoutMs),
    String(timeouts.lockTimeoutMs),
    String(timeouts.idleInTransactionTimeoutMs),
    true,
  ];

  (client as unknown as { query: (...args: unknown[]) => unknown }).query =
    function timeoutAwareClientQuery(...args: unknown[]) {
      if (!isBeginStatement(args[0])) {
        return rawQuery(...args);
      }

      const lastArg = args.at(-1);
      if (typeof lastArg === "function") {
        const callback = lastArg as (...cbArgs: unknown[]) => unknown;
        const wrappedCallback = AsyncLocalStorage.bind(function afterBeginCallback(
          this: unknown,
          err: unknown,
          res: unknown,
        ) {
          if (err) {
            return callback.call(this, err, res);
          }
          const applyLocal = rawQuery(SET_SESSION_TIMEOUTS_SQL, localParams);
          if (isPromiseLike(applyLocal)) {
            void applyLocal.then(
              () => callback.call(this, undefined, res),
              (setErr: unknown) => callback.call(this, setErr, undefined),
            );
            return;
          }
          return callback.call(this, undefined, res);
        });
        return rawQuery(...args.with(-1, wrappedCallback));
      }

      const result = rawQuery(...args);
      if (isPromiseLike(result)) {
        return result.then(async (resolved) => {
          await rawQuery(SET_SESSION_TIMEOUTS_SQL, localParams);
          return resolved;
        });
      }
      return result;
    };
}

/**
 * Applies `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` via
 * post-handshake `set_config` instead of PostgreSQL StartupMessage options so connections work
 * through PgBouncer `pool_mode = transaction` with `ignore_startup_parameters = extra_float_digits`.
 * Also applies transaction-local `set_config(..., true)` right after `BEGIN` so timeouts hold
 * deterministically on the pinned PgBouncer backend even under mixed-pool concurrency.
 */
function attachSessionTimeoutGuard(pool: Pool, timeouts: SessionTimeoutSettings): void {
  const originalPoolConnect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const sessionParams = [
    String(timeouts.statementTimeoutMs),
    String(timeouts.lockTimeoutMs),
    String(timeouts.idleInTransactionTimeoutMs),
    false,
  ];

  const initializeClient = async (client: PoolClient): Promise<void> => {
    if (timeoutInitializedClients.has(client)) {
      return;
    }
    const rawQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
    await rawQuery(SET_SESSION_TIMEOUTS_SQL, sessionParams);
    timeoutInitializedClients.add(client);
    attachClientTransactionTimeouts(client, rawQuery, timeouts);
  };

  (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect =
    function timeoutAwarePoolConnect(...args: unknown[]) {
      const callback =
        typeof args[0] === "function" ? (args[0] as (...cbArgs: unknown[]) => void) : null;
      if (callback) {
        const snapshot = AsyncLocalStorage.snapshot();
        return originalPoolConnect(
          (
            err: unknown,
            client: PoolClient | undefined,
            done: ((releaseErr?: unknown) => void) | undefined,
          ) => {
            if (err || !client || timeoutInitializedClients.has(client)) {
              snapshot(() => callback(err, client, done));
              return;
            }
            void initializeClient(client).then(
              () => {
                snapshot(() => callback(undefined, client, done));
              },
              (initErr: unknown) => {
                try {
                  done?.(initErr);
                } catch {
                  // Ignore double-release if the client already errored.
                }
                snapshot(() => callback(initErr, undefined, done));
              },
            );
          },
        );
      }

      const result = originalPoolConnect(...args);
      if (isPromiseLike(result)) {
        return result.then(async (client) => {
          if (client && typeof client === "object") {
            const poolClient = client as PoolClient;
            try {
              await initializeClient(poolClient);
            } catch (initErr) {
              poolClient.release(initErr instanceof Error ? initErr : undefined);
              throw initErr;
            }
          }
          return client;
        });
      }
      return result;
    };
}

export function createDbPool(connectionString: string, config?: CreateDbPoolConfig): Pool {
  const {
    sslOptions,
    ssl: explicitSsl,
    statement_timeout,
    lock_timeout,
    idle_in_transaction_session_timeout,
    slowQueryThresholdMs,
    maxSlowQuerySqlLength = DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
    onSlowQuery,
    onPoolError,
    ...poolConfig
  } = config ?? {};

  let effectiveConnectionString = connectionString;
  let effectiveSsl = explicitSsl;
  if (sslOptions !== undefined) {
    const resolvedTls = resolveDbConnectionTls(connectionString, sslOptions);
    effectiveConnectionString = resolvedTls.connectionString;
    effectiveSsl = resolvedTls.ssl;
  } else if (explicitSsl !== undefined) {
    // Strip URL SSL params so pg-connection-string never overwrites an explicit ssl object/CA.
    const parsed = URL.parse(connectionString);
    const urlSslMode = parsed?.searchParams.get("sslmode")?.trim().toLowerCase();
    const urlSslParam = parsed?.searchParams.get("ssl")?.trim().toLowerCase();
    const urlDisablesSsl =
      urlSslMode === "disable" || urlSslParam === "false" || urlSslParam === "0";
    const urlEnablesSsl =
      (urlSslMode !== undefined && urlSslMode !== "disable") ||
      urlSslParam === "true" ||
      urlSslParam === "1" ||
      Boolean(parsed?.searchParams.get("sslrootcert") || parsed?.searchParams.get("sslca"));
    if (explicitSsl === false && urlEnablesSsl) {
      throw new Error(
        `Conflicting database TLS configuration: explicit ssl=false conflicts with DATABASE_URL TLS parameters (sslmode=${urlSslMode ?? "unset"})`,
      );
    }
    if (explicitSsl !== false && urlDisablesSsl) {
      throw new Error(
        "Conflicting database TLS configuration: DATABASE_URL disables SSL while explicit ssl option enables TLS",
      );
    }
    effectiveConnectionString = stripUrlSslParams(connectionString);
  } else {
    const resolvedTls = resolveDbConnectionTls(connectionString);
    effectiveConnectionString = resolvedTls.connectionString;
    effectiveSsl = resolvedTls.ssl;
  }

  const timeouts: SessionTimeoutSettings = {
    statementTimeoutMs: normalizeTimeoutMs(statement_timeout, DEFAULT_DB_STATEMENT_TIMEOUT_MS),
    lockTimeoutMs: normalizeTimeoutMs(lock_timeout, DEFAULT_DB_LOCK_TIMEOUT_MS),
    idleInTransactionTimeoutMs: normalizeTimeoutMs(
      idle_in_transaction_session_timeout,
      DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    ),
  };

  const pool = new Pool({
    connectionString: effectiveConnectionString,
    max: DEFAULT_DB_POOL_MAX,
    idleTimeoutMillis: DEFAULT_DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DEFAULT_DB_CONNECTION_TIMEOUT_MS,
    ...(effectiveSsl !== undefined ? { ssl: effectiveSsl } : {}),
    ...poolConfig,
  });

  attachSessionTimeoutGuard(pool, timeouts);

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
