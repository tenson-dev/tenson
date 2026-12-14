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

const URL_SSL_PARAMS = [
  "ssl",
  "sslmode",
  "sslrootcert",
  "sslca",
  "sslcert",
  "sslkey",
  "sslpassword",
  "sslcrl",
  "uselibpqcompat",
] as const;
const BEGIN_STATEMENT_RE = /^\s*(?:begin|start\s+transaction)\b/iu;
const END_TRANSACTION_RE = /^\s*(?:commit|end|abort)\b|^\s*rollback\b(?!\s+to\b)/iu;
const SELF_CONTAINED_TX_END_RE = /\b(?:commit|rollback|end|abort)\b\s*;?\s*$/iu;
const NON_TRANSACTIONAL_STATEMENT_RE =
  /\b(?:create\s+(?:unique\s+)?index|drop\s+index|reindex)\s+concurrently\b|^\s*(?:vacuum|discard|create\s+database|drop\s+database|alter\s+system|prepare\s+transaction|commit\s+prepared|rollback\s+prepared|set\s+(?!local\b)|reset\b)\b/iu;

interface ClientTimeoutState {
  inTransaction: boolean;
  pending: Promise<void>;
}

const clientTimeoutStates = new WeakMap<PoolClient, ClientTimeoutState>();

function readTlsPem(pemOrPath: string): string {
  return pemOrPath.includes("-----BEGIN")
    ? pemOrPath.replaceAll("\\n", "\n")
    : existsSync(pemOrPath)
      ? readFileSync(pemOrPath, "utf8")
      : pemOrPath;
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

  const ca = caRaw ? readTlsPem(caRaw) : undefined;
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
  const urlCertRaw = parsed?.searchParams.get("sslcert")?.trim() || undefined;
  const urlKeyRaw = parsed?.searchParams.get("sslkey")?.trim() || undefined;
  const urlPassword = parsed?.searchParams.get("sslpassword") ?? undefined;
  const hasUrlClientCert = Boolean(urlCertRaw || urlKeyRaw || urlPassword !== undefined);

  const urlDisablesSsl = urlSslMode === "disable" || urlSslParam === "false" || urlSslParam === "0";
  const urlEnablesSsl =
    (urlSslMode !== undefined && urlSslMode !== "disable") ||
    urlSslParam === "true" ||
    urlSslParam === "1" ||
    Boolean(urlCaRaw) ||
    hasUrlClientCert;
  const urlVerifiesCert =
    urlSslMode === "verify-full" || urlSslMode === "verify-ca" || Boolean(urlCaRaw);
  const urlExplicitlySkipsVerify = urlSslMode === "no-verify";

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
  if ((urlSslMode === "verify-full" || urlSslMode === "verify-ca") && envMode === "require") {
    throw new Error(
      `Conflicting database TLS configuration: DATABASE_URL sslmode=${urlSslMode} conflicts with DB_SSL_MODE=require`,
    );
  }
  if (
    urlExplicitlySkipsVerify &&
    (envMode === "verify-full" || Boolean(envCaRaw) || envRejectUnauthorized === true)
  ) {
    throw new Error(
      "Conflicting database TLS configuration: DATABASE_URL sslmode=no-verify conflicts with strict certificate verification",
    );
  }

  const clientCertOptions: Pick<TlsConnectionOptions, "cert" | "key" | "passphrase"> = {
    ...(urlCertRaw ? { cert: readTlsPem(urlCertRaw) } : {}),
    ...(urlKeyRaw ? { key: readTlsPem(urlKeyRaw) } : {}),
    ...(urlPassword !== undefined ? { passphrase: urlPassword } : {}),
  };

  if (hasEnvSsl) {
    const resolvedSsl = resolveDbSslConfig({
      mode: envMode,
      ca: envCaRaw ?? urlCaRaw,
      rejectUnauthorized: envRejectUnauthorized,
    });
    const mergedSsl =
      resolvedSsl && typeof resolvedSsl === "object"
        ? { ...resolvedSsl, ...clientCertOptions }
        : resolvedSsl;
    return {
      connectionString: stripUrlSslParams(connectionString),
      ssl: mergedSsl,
    };
  }

  if (urlDisablesSsl) {
    return {
      connectionString: stripUrlSslParams(connectionString),
      ssl: false,
    };
  }

  if (urlCaRaw || hasUrlClientCert) {
    const rejectUnauthorized = urlExplicitlySkipsVerify
      ? false
      : urlVerifiesCert || (urlSslMode !== "require" && urlSslMode !== "prefer");
    return {
      connectionString: stripUrlSslParams(connectionString),
      ssl: {
        rejectUnauthorized,
        ...(urlCaRaw ? { ca: readTlsPem(urlCaRaw) } : {}),
        ...clientCertOptions,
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

function extractRawSqlText(firstArg: unknown): string | null {
  if (typeof firstArg === "string") {
    return firstArg;
  }
  if (
    firstArg &&
    typeof firstArg === "object" &&
    "text" in firstArg &&
    typeof (firstArg as { text?: unknown }).text === "string"
  ) {
    return (firstArg as { text: string }).text;
  }
  return null;
}

function buildSetLocalTimeoutsSql(timeouts: SessionTimeoutSettings): string {
  return (
    `SET LOCAL statement_timeout = '${timeouts.statementTimeoutMs}ms'; ` +
    `SET LOCAL lock_timeout = '${timeouts.lockTimeoutMs}ms'; ` +
    `SET LOCAL idle_in_transaction_session_timeout = '${timeouts.idleInTransactionTimeoutMs}ms'`
  );
}

function attachClientTransactionTimeouts(
  client: PoolClient,
  timeouts: SessionTimeoutSettings,
): void {
  if (timeoutWrappedClients.has(client)) {
    return;
  }
  timeoutWrappedClients.add(client);

  const rawQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  const setLocalSql = buildSetLocalTimeoutsSql(timeouts);
  const beginAndSetLocalSql = `BEGIN; ${setLocalSql}`;
  const state: ClientTimeoutState = {
    inTransaction: false,
    pending: Promise.resolve(),
  };
  clientTimeoutStates.set(client, state);

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = state.pending.then(fn, fn);
    state.pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const executeQuery = async (queryArgs: unknown[]): Promise<unknown> => {
    const sqlText = extractRawSqlText(queryArgs[0]);

    if (sqlText !== null && BEGIN_STATEMENT_RE.test(sqlText)) {
      const isSelfContained = SELF_CONTAINED_TX_END_RE.test(sqlText);
      const beginResult = await (rawQuery(...queryArgs) as Promise<unknown>);
      if (!isSelfContained) {
        state.inTransaction = true;
        try {
          await (rawQuery(setLocalSql) as Promise<unknown>);
        } catch (error) {
          state.inTransaction = false;
          await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
          throw error;
        }
      }
      return beginResult;
    }

    if (sqlText !== null && END_TRANSACTION_RE.test(sqlText)) {
      try {
        return await (rawQuery(...queryArgs) as Promise<unknown>);
      } finally {
        state.inTransaction = false;
      }
    }

    if (
      state.inTransaction ||
      sqlText === null ||
      isSubmittable(queryArgs[0]) ||
      NON_TRANSACTIONAL_STATEMENT_RE.test(sqlText)
    ) {
      return await (rawQuery(...queryArgs) as Promise<unknown>);
    }

    // Wrap standalone autocommit statements in a transaction-local `SET LOCAL` block so
    // timeouts hold deterministically on whichever PgBouncer transaction-pool backend handles
    // the query without ever polluting session-level GUCs for other pools.
    await (rawQuery(beginAndSetLocalSql) as Promise<unknown>);
    try {
      const result = await (rawQuery(...queryArgs) as Promise<unknown>);
      await (rawQuery("COMMIT") as Promise<unknown>);
      return result;
    } catch (error) {
      await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
      throw error;
    }
  };

  (client as unknown as { query: (...args: unknown[]) => unknown }).query =
    function timeoutAwareClientQuery(...args: unknown[]) {
      if (isSubmittable(args[0])) {
        return rawQuery(...args);
      }

      const lastArg = args.at(-1);
      if (typeof lastArg === "function") {
        const callback = lastArg as (...cbArgs: unknown[]) => unknown;
        const wrappedCallback = AsyncLocalStorage.bind(callback);
        const queryArgsWithoutCb = args.slice(0, -1);
        void enqueue(() => executeQuery(queryArgsWithoutCb)).then(
          (res) => wrappedCallback(undefined, res),
          (err: unknown) => wrappedCallback(err, undefined),
        );
        return undefined;
      }

      return enqueue(() => executeQuery(args));
    };
}

/**
 * Applies `statement_timeout`, `lock_timeout`, and `idle_in_transaction_session_timeout` via
 * transaction-local `SET LOCAL` instead of PostgreSQL StartupMessage parameters or session-level
 * `set_config(..., false)`. This works seamlessly through PgBouncer `pool_mode = transaction`
 * (`ignore_startup_parameters = extra_float_digits`), guarantees every autocommit query and
 * explicit transaction enforces its own pool's timeouts across backend switches, and never leaks
 * GUC values onto shared backends.
 */
function attachSessionTimeoutGuard(pool: Pool, timeouts: SessionTimeoutSettings): void {
  const originalPoolConnect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;

  const ensureWrapped = (client: PoolClient): void => {
    if (!timeoutInitializedClients.has(client)) {
      timeoutInitializedClients.add(client);
      attachClientTransactionTimeouts(client, timeouts);
    }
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
            if (!err && client) {
              ensureWrapped(client);
            }
            snapshot(() => callback(err, client, done));
          },
        );
      }

      const result = originalPoolConnect(...args);
      if (isPromiseLike(result)) {
        return result.then((client) => {
          if (client && typeof client === "object") {
            ensureWrapped(client as PoolClient);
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
    // Strip URL SSL params so pg-connection-string never overwrites an explicit ssl object/CA,
    // while preserving client cert/key/passphrase from the URL when explicit ssl is an object.
    const parsed = URL.parse(connectionString);
    const urlSslMode = parsed?.searchParams.get("sslmode")?.trim().toLowerCase();
    const urlSslParam = parsed?.searchParams.get("ssl")?.trim().toLowerCase();
    const urlCaRaw =
      parsed?.searchParams.get("sslrootcert")?.trim() ||
      parsed?.searchParams.get("sslca")?.trim() ||
      undefined;
    const urlCertRaw = parsed?.searchParams.get("sslcert")?.trim() || undefined;
    const urlKeyRaw = parsed?.searchParams.get("sslkey")?.trim() || undefined;
    const urlPassword = parsed?.searchParams.get("sslpassword") ?? undefined;
    const urlDisablesSsl =
      urlSslMode === "disable" || urlSslParam === "false" || urlSslParam === "0";
    const urlEnablesSsl =
      (urlSslMode !== undefined && urlSslMode !== "disable") ||
      urlSslParam === "true" ||
      urlSslParam === "1" ||
      Boolean(urlCaRaw || urlCertRaw || urlKeyRaw || urlPassword !== undefined);
    const urlVerifiesCert =
      urlSslMode === "verify-full" || urlSslMode === "verify-ca" || Boolean(urlCaRaw);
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
    if (
      explicitSsl &&
      typeof explicitSsl === "object" &&
      explicitSsl.rejectUnauthorized === false &&
      urlVerifiesCert
    ) {
      throw new Error(
        `Conflicting database TLS configuration: explicit rejectUnauthorized=false conflicts with DATABASE_URL certificate verification (sslmode=${urlSslMode ?? "sslrootcert"})`,
      );
    }
    if (explicitSsl && typeof explicitSsl === "object") {
      effectiveSsl = {
        ...(urlCaRaw && !explicitSsl.ca ? { ca: readTlsPem(urlCaRaw) } : {}),
        ...(urlCertRaw && !explicitSsl.cert ? { cert: readTlsPem(urlCertRaw) } : {}),
        ...(urlKeyRaw && !explicitSsl.key ? { key: readTlsPem(urlKeyRaw) } : {}),
        ...(urlPassword !== undefined && !explicitSsl.passphrase
          ? { passphrase: urlPassword }
          : {}),
        ...explicitSsl,
      };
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
