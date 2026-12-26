import { Pool, type PoolConfig } from "pg";

import { attachSessionTimeoutGuard } from "./client-timeouts";
import {
  type SlowQueryEvent,
  DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
  attachSlowQueryHook,
} from "./slow-query";
import {
  extractAndStripUrlTimeoutParams,
  type SessionTimeoutSettings,
  normalizeTimeoutMs,
} from "./timeouts";
import { type DbSslOptions, resolveDbConnectionTls, readTlsPem, stripUrlSslParams } from "./tls";

export type DbPool = Pool;

export const DEFAULT_DB_POOL_MAX = 10;
export const DEFAULT_DB_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_DB_CONNECTION_TIMEOUT_MS = 5_000;
export const DEFAULT_DB_STATEMENT_TIMEOUT_MS = 30_000;
export const DEFAULT_DB_LOCK_TIMEOUT_MS = 10_000;
export const DEFAULT_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

export interface CreateDbPoolConfig extends Omit<PoolConfig, "connectionString"> {
  readonly sslOptions?: DbSslOptions;
  readonly slowQueryThresholdMs?: number;
  readonly maxSlowQuerySqlLength?: number;
  readonly onSlowQuery?: (event: SlowQueryEvent) => void;
  readonly onPoolError?: (error: Error) => void;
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

  const extractedTimeouts = extractAndStripUrlTimeoutParams(effectiveConnectionString);
  effectiveConnectionString = extractedTimeouts.connectionString;

  const timeouts: SessionTimeoutSettings = {
    statementTimeoutMs: normalizeTimeoutMs(
      statement_timeout ?? extractedTimeouts.statementTimeoutMs,
      DEFAULT_DB_STATEMENT_TIMEOUT_MS,
    ),
    lockTimeoutMs: normalizeTimeoutMs(
      lock_timeout ?? extractedTimeouts.lockTimeoutMs,
      DEFAULT_DB_LOCK_TIMEOUT_MS,
    ),
    idleInTransactionTimeoutMs: normalizeTimeoutMs(
      idle_in_transaction_session_timeout ?? extractedTimeouts.idleInTransactionTimeoutMs,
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

export {
  type DbSslMode,
  type DbSslOptions,
  type ResolvedDbConnectionTls,
  parseDbBooleanEnv,
  parseDbSslEnv,
  resolveDbSslConfig,
  resolveDbConnectionTls,
} from "./tls";

export {
  DEFAULT_SLOW_QUERY_SQL_MAX_LENGTH,
  type SlowQueryEvent,
  truncateSqlForLog,
} from "./slow-query";
