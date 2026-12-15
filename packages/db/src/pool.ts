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
const URL_TIMEOUT_PARAMS = [
  "statement_timeout",
  "lock_timeout",
  "idle_in_transaction_session_timeout",
] as const;
const BEGIN_STATEMENT_RE = /^(?:begin|start\s+transaction)\b/iu;
const CHAIN_TRANSACTION_RE = /^(?:commit|end|rollback|abort)\b.*\band\s+chain\b/iu;
const END_TRANSACTION_RE =
  /^(?:commit|end|abort)\b|^rollback\b(?!\s+(?:work\s+|transaction\s+)?to\b)/iu;
const NON_TRANSACTIONAL_STATEMENT_RE =
  /^(?:create\s+(?:unique\s+)?index\s+concurrently|drop\s+index\s+concurrently)\b|^reindex\b|^(?:vacuum|discard|create\s+database|drop\s+database|create\s+tablespace|drop\s+tablespace|create\s+subscription|drop\s+subscription|alter\s+system|prepare\s+transaction|commit\s+prepared|rollback\s+prepared|set\s+(?!local\b)|reset\b)\b/iu;

const TRUTHY_BOOL_ENV_VALUES = new Set(["true", "1", "yes", "y", "on", "enabled"]);
const FALSY_BOOL_ENV_VALUES = new Set(["false", "0", "no", "n", "off", "disabled"]);

/**
 * Parses an optional boolean environment variable using the exact same vocabulary as
 * Zod v4 `z.stringbool()` (`true`/`1`/`yes`/`y`/`on`/`enabled`, `false`/`0`/`no`/`n`/`off`/`disabled`),
 * failing fast on unrecognized values so API, Worker, and standalone migration CLI share one contract.
 */
export function parseDbBooleanEnv(
  raw: string | undefined,
  envName = "DB_SSL_REJECT_UNAUTHORIZED",
): boolean | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  if (TRUTHY_BOOL_ENV_VALUES.has(value)) return true;
  if (FALSY_BOOL_ENV_VALUES.has(value)) return false;
  throw new Error(
    `Invalid ${envName} "${raw}": expected a boolean value (true/false, 1/0, yes/no, on/off)`,
  );
}

/**
 * Parses `DB_SSL_MODE`, `DB_SSL_CA`, and `DB_SSL_REJECT_UNAUTHORIZED` using one shared contract
 * across API, Worker, and the standalone migration CLI.
 */
export function parseDbSslEnv(env: Readonly<Record<string, string | undefined>>): DbSslOptions {
  const rawMode = env.DB_SSL_MODE?.trim();
  let mode: DbSslMode | undefined;
  if (rawMode) {
    if (rawMode === "disable" || rawMode === "require" || rawMode === "verify-full") {
      mode = rawMode;
    } else {
      throw new Error(
        `Invalid DB_SSL_MODE "${env.DB_SSL_MODE}": expected "disable", "require", or "verify-full"`,
      );
    }
  }
  const ca = env.DB_SSL_CA?.trim() || undefined;
  const rejectUnauthorized = parseDbBooleanEnv(
    env.DB_SSL_REJECT_UNAUTHORIZED,
    "DB_SSL_REJECT_UNAUTHORIZED",
  );
  return { mode, ca, rejectUnauthorized };
}

interface ClientTimeoutState {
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

function parsePgDurationMs(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  const match = /^(\d+)(ms|s|min|h)?$/u.exec(trimmed);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value) || value < 0) return undefined;
  switch (match[2]) {
    case "s":
      return value * 1_000;
    case "min":
      return value * 60_000;
    case "h":
      return value * 3_600_000;
    default:
      return value;
  }
}

interface ExtractedUrlTimeouts {
  readonly connectionString: string;
  readonly statementTimeoutMs?: number;
  readonly lockTimeoutMs?: number;
  readonly idleInTransactionTimeoutMs?: number;
}

function extractAndStripUrlTimeoutParams(connectionString: string): ExtractedUrlTimeouts {
  const parsed = URL.parse(connectionString);
  if (!parsed) return { connectionString };
  const statementTimeoutMs = parsePgDurationMs(parsed.searchParams.get("statement_timeout"));
  const lockTimeoutMs = parsePgDurationMs(parsed.searchParams.get("lock_timeout"));
  const idleInTransactionTimeoutMs = parsePgDurationMs(
    parsed.searchParams.get("idle_in_transaction_session_timeout"),
  );
  let changed = false;
  for (const key of URL_TIMEOUT_PARAMS) {
    if (parsed.searchParams.has(key)) {
      parsed.searchParams.delete(key);
      changed = true;
    }
  }
  return {
    connectionString: changed ? parsed.href : connectionString,
    statementTimeoutMs,
    lockTimeoutMs,
    idleInTransactionTimeoutMs,
  };
}

function normalizeTimeoutMs(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed =
    typeof raw === "number" ? raw : typeof raw === "string" ? parsePgDurationMs(raw) : undefined;
  if (parsed === undefined || !Number.isFinite(parsed) || parsed < 0) return fallback;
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

interface TopLevelSqlStatement {
  readonly start: number;
  readonly end: number;
  readonly trimmed: string;
}

function isPgIdentStart(ch: string): boolean {
  return /[A-Za-z_\u0080-\uFFFF]/u.test(ch);
}

function isPgIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$\u0080-\uFFFF]/u.test(ch);
}

function isPgDollarTagPart(ch: string): boolean {
  return /[A-Za-z0-9_\u0080-\uFFFF]/u.test(ch);
}

function matchDollarQuoteTag(sql: string, index: number): string | null {
  if (sql[index] !== "$") return null;
  let end = index + 1;
  while (end < sql.length) {
    const ch = sql[end]!;
    if (ch === "$") {
      return sql.slice(index, end + 1);
    }
    if (!isPgDollarTagPart(ch) || (end === index + 1 && /[0-9]/u.test(ch))) {
      return null;
    }
    end += 1;
  }
  return null;
}

function stripLeadingSqlComments(sql: string): string {
  let i = 0;
  const len = sql.length;
  while (i < len) {
    const ch = sql[i]!;
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }
    break;
  }
  return sql.slice(i).trim();
}

function splitTopLevelSqlStatements(sql: string): TopLevelSqlStatement[] {
  const statements: TopLevelSqlStatement[] = [];
  let stmtStart = 0;
  let i = 0;
  const len = sql.length;

  const pushSlice = (end: number) => {
    const trimmed = stripLeadingSqlComments(sql.slice(stmtStart, end));
    if (trimmed.length > 0) {
      statements.push({ start: stmtStart, end, trimmed });
    }
  };

  while (i < len) {
    const ch = sql[i]!;
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === "'") {
      const prev = i > 0 ? sql[i - 1] : "";
      const isEscapeString = (prev === "e" || prev === "E") && (i < 2 || !/\w/u.test(sql[i - 2]!));
      i += 1;
      while (i < len) {
        if (isEscapeString && sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (isPgIdentStart(ch)) {
      if ((ch === "e" || ch === "E") && sql[i + 1] === "'") {
        i += 1;
        continue;
      }
      i += 1;
      while (i < len && isPgIdentPart(sql[i]!)) {
        i += 1;
      }
      continue;
    }
    if (ch === "$") {
      const tag = matchDollarQuoteTag(sql, i);
      if (tag) {
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        i = closeIdx === -1 ? len : closeIdx + tag.length;
        continue;
      }
    }
    if (ch === ";") {
      pushSlice(i);
      i += 1;
      stmtStart = i;
      continue;
    }
    i += 1;
  }

  pushSlice(len);
  return statements;
}

function getClientTransactionStatus(client: PoolClient): string | null {
  return (
    (
      client as PoolClient & {
        getTransactionStatus?: () => string | null;
      }
    ).getTransactionStatus?.() ?? null
  );
}

function isClientInTransaction(client: PoolClient): boolean {
  const status = getClientTransactionStatus(client);
  return status === "T" || status === "E";
}

/**
 * Strips SQL comments (`-- ...`, nested `/* ... *\/`) and quoted literals/identifiers
 * (`'...'`, `E'...'`, `"..."`, `$tag$...$tag$`) into single spaces so statement classification
 * inspects real SQL keywords rather than comments or string literal payloads.
 */
function extractSqlKeywordStream(sql: string): string {
  let out = "";
  let i = 0;
  const len = sql.length;

  const appendSpace = () => {
    if (out.length > 0 && !out.endsWith(" ")) {
      out += " ";
    }
  };

  while (i < len) {
    const ch = sql[i]!;
    if (/\s/u.test(ch)) {
      appendSpace();
      i += 1;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      appendSpace();
      i += 2;
      while (i < len && sql[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      appendSpace();
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === "'") {
      const prev = i > 0 ? sql[i - 1] : "";
      const isEscapeString = (prev === "e" || prev === "E") && (i < 2 || !/\w/u.test(sql[i - 2]!));
      appendSpace();
      i += 1;
      while (i < len) {
        if (isEscapeString && sql[i] === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '"') {
      appendSpace();
      i += 1;
      while (i < len) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (isPgIdentStart(ch)) {
      if ((ch === "e" || ch === "E") && sql[i + 1] === "'") {
        i += 1;
        continue;
      }
      const start = i;
      i += 1;
      while (i < len && isPgIdentPart(sql[i]!)) {
        i += 1;
      }
      out += sql.slice(start, i);
      continue;
    }
    if (ch === "$") {
      const tag = matchDollarQuoteTag(sql, i);
      if (tag) {
        appendSpace();
        i += tag.length;
        const closeIdx = sql.indexOf(tag, i);
        i = closeIdx === -1 ? len : closeIdx + tag.length;
        continue;
      }
    }
    out += ch;
    i += 1;
  }

  return out.trim();
}

interface BatchSplicePoint {
  readonly afterStatementIndex: number;
  readonly offset: number;
}

interface AutocommitRunWrap {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly emitCommit: boolean;
}

type TransactionSqlPlan =
  | { readonly kind: "passthrough" }
  | { readonly kind: "begin-single" }
  | { readonly kind: "chain-single" }
  | {
      readonly kind: "tx-batch";
      readonly splicePoints: readonly BatchSplicePoint[];
      readonly autocommitWraps: readonly AutocommitRunWrap[];
      readonly needsTrailingSetLocal: boolean;
      readonly endsInIdle: boolean;
      readonly hasLeadingAutocommitWrap: boolean;
    }
  | { readonly kind: "autocommit" };

function analyzeSqlForTransaction(sql: string, currentlyInTx: boolean): TransactionSqlPlan {
  const statements = splitTopLevelSqlStatements(sql);
  if (statements.length === 0) {
    return { kind: "passthrough" };
  }
  const keywordStatements = statements
    .map((stmt) => ({
      ...stmt,
      keywords: extractSqlKeywordStream(sql.slice(stmt.start, stmt.end)),
    }))
    .filter((stmt) => stmt.keywords.length > 0);
  if (keywordStatements.length === 0) {
    return { kind: "passthrough" };
  }

  const isBegin = (kw: string) => BEGIN_STATEMENT_RE.test(kw);
  const isChainEnd = (kw: string) => CHAIN_TRANSACTION_RE.test(kw);
  const isPlainEnd = (kw: string) => END_TRANSACTION_RE.test(kw) && !isChainEnd(kw);
  const isNonTx = (kw: string) => NON_TRANSACTIONAL_STATEMENT_RE.test(kw);
  const hasTxControl = keywordStatements.some(
    (stmt) => isBegin(stmt.keywords) || isChainEnd(stmt.keywords) || isPlainEnd(stmt.keywords),
  );

  if (!hasTxControl) {
    if (currentlyInTx || keywordStatements.some((stmt) => isNonTx(stmt.keywords))) {
      return { kind: "passthrough" };
    }
    return { kind: "autocommit" };
  }

  if (keywordStatements.length === 1) {
    const only = keywordStatements[0]!;
    if (isBegin(only.keywords)) {
      return currentlyInTx ? { kind: "passthrough" } : { kind: "begin-single" };
    }
    if (isChainEnd(only.keywords)) {
      return { kind: "chain-single" };
    }
    return { kind: "passthrough" };
  }

  const splicePoints: BatchSplicePoint[] = [];
  const autocommitWraps: AutocommitRunWrap[] = [];
  let needsTrailingSetLocal = false;
  let txActive = currentlyInTx;
  let runStartIndex: number | null = null;

  const flushAutocommitRun = (endIndex: number, emitCommit: boolean) => {
    if (runStartIndex === null) return;
    autocommitWraps.push({
      startIndex: runStartIndex,
      endIndex,
      startOffset: keywordStatements[runStartIndex]!.start,
      endOffset: keywordStatements[endIndex]!.end,
      emitCommit,
    });
    runStartIndex = null;
  };

  for (let i = 0; i < keywordStatements.length; i += 1) {
    const stmt = keywordStatements[i]!;
    const hasFollowing = i < keywordStatements.length - 1;
    if (isBegin(stmt.keywords)) {
      const hadLeadingRun = runStartIndex !== null;
      flushAutocommitRun(i - 1, false);
      if (hadLeadingRun) {
        // The leading synthetic `BEGIN; SET LOCAL ...` already opened the same transaction
        // block that PostgreSQL's implicit multi-statement transaction promotes at `BEGIN`,
        // so we neither commit before `BEGIN` nor re-inject `SET LOCAL` after it.
        txActive = true;
      } else if (!txActive) {
        txActive = true;
        if (hasFollowing) {
          splicePoints.push({ afterStatementIndex: i, offset: stmt.end });
        } else {
          needsTrailingSetLocal = true;
        }
      }
      continue;
    }
    if (isChainEnd(stmt.keywords)) {
      flushAutocommitRun(i - 1, false);
      txActive = true;
      if (hasFollowing) {
        splicePoints.push({ afterStatementIndex: i, offset: stmt.end });
      } else {
        needsTrailingSetLocal = true;
      }
      continue;
    }
    if (isPlainEnd(stmt.keywords)) {
      flushAutocommitRun(i - 1, false);
      txActive = false;
      continue;
    }
    if (!txActive && !isNonTx(stmt.keywords)) {
      if (runStartIndex === null) {
        runStartIndex = i;
      }
    } else {
      flushAutocommitRun(i - 1, false);
    }
  }
  flushAutocommitRun(keywordStatements.length - 1, true);

  return {
    kind: "tx-batch",
    splicePoints,
    autocommitWraps,
    needsTrailingSetLocal,
    endsInIdle: !txActive,
    hasLeadingAutocommitWrap: autocommitWraps.some((wrap) => wrap.startIndex === 0),
  };
}

function buildSetLocalTimeoutsSql(timeouts: SessionTimeoutSettings): string {
  return (
    `SET LOCAL statement_timeout = '${timeouts.statementTimeoutMs}ms'; ` +
    `SET LOCAL lock_timeout = '${timeouts.lockTimeoutMs}ms'; ` +
    `SET LOCAL idle_in_transaction_session_timeout = '${timeouts.idleInTransactionTimeoutMs}ms'`
  );
}

const INJECTED_SET_LOCAL_COUNT = 3;
const INJECTED_WRAP_PREFIX_COUNT = 1 + INJECTED_SET_LOCAL_COUNT;
const INJECTED_WRAP_SUFFIX_COUNT = 1;

function spliceSetLocalIntoTxBatch(
  sql: string,
  splicePoints: readonly BatchSplicePoint[],
  autocommitWraps: readonly AutocommitRunWrap[],
  setLocalSql: string,
): string {
  if (splicePoints.length === 0 && autocommitWraps.length === 0) {
    return sql;
  }
  interface EditOp {
    readonly offset: number;
    readonly endOffset: number;
    readonly priority: number;
    readonly replacement: string;
  }
  const ops: EditOp[] = [];
  for (const point of splicePoints) {
    const afterSemicolon = sql[point.offset] === ";" ? point.offset + 1 : point.offset;
    ops.push({
      offset: point.offset,
      endOffset: afterSemicolon,
      priority: 1,
      replacement: `; ${setLocalSql}; `,
    });
  }
  for (const wrap of autocommitWraps) {
    ops.push({
      offset: wrap.startOffset,
      endOffset: wrap.startOffset,
      priority: 2,
      replacement: `BEGIN; ${setLocalSql}; `,
    });
    if (wrap.emitCommit) {
      const afterSemicolon = sql[wrap.endOffset] === ";" ? wrap.endOffset + 1 : wrap.endOffset;
      const trailingSemicolon = afterSemicolon > wrap.endOffset ? "; " : "";
      ops.push({
        offset: wrap.endOffset,
        endOffset: afterSemicolon,
        priority: 0,
        replacement: `; COMMIT${trailingSemicolon}`,
      });
    }
  }
  ops.sort((a, b) => b.offset - a.offset || b.priority - a.priority);
  let rewritten = sql;
  for (const op of ops) {
    rewritten = `${rewritten.slice(0, op.offset)}${op.replacement}${rewritten.slice(op.endOffset)}`;
  }
  return rewritten;
}

function stripInjectedSetResults(
  result: unknown,
  splicePoints: readonly BatchSplicePoint[],
  autocommitWraps: readonly AutocommitRunWrap[],
): unknown {
  if ((splicePoints.length === 0 && autocommitWraps.length === 0) || !Array.isArray(result)) {
    return result;
  }
  const splicedAfter = new Set(splicePoints.map((point) => point.afterStatementIndex));
  const wrapStarts = new Set(autocommitWraps.map((wrap) => wrap.startIndex));
  const wrapCommitEnds = new Set(
    autocommitWraps.filter((wrap) => wrap.emitCommit).map((wrap) => wrap.endIndex),
  );

  const filtered: unknown[] = [];
  let originalIndex = 0;
  let resultIndex = 0;
  while (resultIndex < result.length) {
    if (wrapStarts.has(originalIndex)) {
      const prefixSlice = result.slice(resultIndex, resultIndex + INJECTED_WRAP_PREFIX_COUNT);
      const validPrefix =
        prefixSlice.length === INJECTED_WRAP_PREFIX_COUNT &&
        (prefixSlice[0] as { command?: unknown } | undefined)?.command === "BEGIN" &&
        prefixSlice
          .slice(1)
          .every((entry) => Boolean(entry) && (entry as { command?: unknown }).command === "SET");
      if (!validPrefix) {
        return result;
      }
      resultIndex += INJECTED_WRAP_PREFIX_COUNT;
    }

    if (resultIndex >= result.length) {
      return result;
    }
    filtered.push(result[resultIndex]);
    resultIndex += 1;

    if (wrapCommitEnds.has(originalIndex)) {
      const commitEntry = result[resultIndex] as { command?: unknown } | undefined;
      if (commitEntry?.command !== "COMMIT") {
        return result;
      }
      resultIndex += INJECTED_WRAP_SUFFIX_COUNT;
    }

    if (splicedAfter.has(originalIndex)) {
      const injectedSlice = result.slice(resultIndex, resultIndex + INJECTED_SET_LOCAL_COUNT);
      const allSets =
        injectedSlice.length === INJECTED_SET_LOCAL_COUNT &&
        injectedSlice.every(
          (entry) => Boolean(entry) && (entry as { command?: unknown }).command === "SET",
        );
      if (!allSets) {
        return result;
      }
      resultIndex += INJECTED_SET_LOCAL_COUNT;
    }
    originalIndex += 1;
  }
  return filtered;
}

function rewriteQueryArgsSql(queryArgs: unknown[], rewrittenSql: string): unknown[] {
  const first = queryArgs[0];
  if (typeof first === "string") {
    return [rewrittenSql, ...queryArgs.slice(1)];
  }
  if (first && typeof first === "object" && "text" in first) {
    return [{ ...(first as Record<string, unknown>), text: rewrittenSql }, ...queryArgs.slice(1)];
  }
  return queryArgs;
}

interface PgSubmittableQuery {
  submit: unknown;
  text?: string;
  callback?: ((err: Error | null, result?: unknown) => void) | null;
  _results?: unknown;
  handleReadyForQuery?: (con: unknown) => unknown;
  handleError?: (err: Error, con?: unknown) => unknown;
  emit?: (event: string, ...args: unknown[]) => boolean;
  once?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

function deliverSubmittableError(target: PgSubmittableQuery, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  if (typeof target.handleError === "function") {
    target.handleError(err);
  } else if (typeof target.callback === "function") {
    target.callback(err);
  } else if (typeof target.emit === "function") {
    target.emit("error", err);
  }
}

function extractTrailingCallback(
  queryArgs: unknown[],
): ((err: Error | null, result?: unknown) => void) | undefined {
  if (queryArgs.length >= 2 && typeof queryArgs[1] === "function") {
    return queryArgs[1] as (err: Error | null, result?: unknown) => void;
  }
  if (queryArgs.length >= 3 && typeof queryArgs[2] === "function") {
    return queryArgs[2] as (err: Error | null, result?: unknown) => void;
  }
  return undefined;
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
    const inTransaction = isClientInTransaction(client);
    const plan = sqlText !== null ? analyzeSqlForTransaction(sqlText, inTransaction) : null;

    if (plan === null || plan.kind === "passthrough") {
      return await (rawQuery(...queryArgs) as Promise<unknown>);
    }

    if (plan.kind === "begin-single") {
      const beginResult = await (rawQuery(...queryArgs) as Promise<unknown>);
      if (getClientTransactionStatus(client) === "T") {
        try {
          await (rawQuery(setLocalSql) as Promise<unknown>);
        } catch (error) {
          await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
          throw error;
        }
      }
      return beginResult;
    }

    if (plan.kind === "chain-single") {
      const chainResult = await (rawQuery(...queryArgs) as Promise<unknown>);
      if (getClientTransactionStatus(client) === "T") {
        await (rawQuery(setLocalSql) as Promise<unknown>);
      }
      return chainResult;
    }

    if (plan.kind === "tx-batch" && sqlText !== null) {
      const rewrittenSql = spliceSetLocalIntoTxBatch(
        sqlText,
        plan.splicePoints,
        plan.autocommitWraps,
        setLocalSql,
      );
      const effectiveArgs =
        rewrittenSql === sqlText ? queryArgs : rewriteQueryArgsSql(queryArgs, rewrittenSql);
      try {
        const batchResult = await (rawQuery(...effectiveArgs) as Promise<unknown>);
        if (plan.needsTrailingSetLocal && getClientTransactionStatus(client) === "T") {
          await (rawQuery(setLocalSql) as Promise<unknown>);
        }
        return stripInjectedSetResults(batchResult, plan.splicePoints, plan.autocommitWraps);
      } catch (error) {
        // Never roll back a caller-owned outer transaction on batch error (preserving SAVEPOINT
        // recovery). Only clean up when the caller started idle and either the batch itself was
        // self-contained or a leading synthetic autocommit wrapper timed out before user BEGIN.
        const errCode = (error as { code?: unknown } | null)?.code;
        if (
          !inTransaction &&
          (plan.endsInIdle || (plan.hasLeadingAutocommitWrap && errCode === "57014"))
        ) {
          await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
        }
        throw error;
      }
    }

    // Wrap standalone autocommit statements in a transaction-local `SET LOCAL` block so
    // timeouts hold deterministically on whichever PgBouncer transaction-pool backend handles
    // the query without ever polluting session-level GUCs for other pools.
    await (rawQuery(beginAndSetLocalSql) as Promise<unknown>);
    try {
      const result = await (rawQuery(...queryArgs) as Promise<unknown>);
      if (isClientInTransaction(client)) {
        await (rawQuery("COMMIT") as Promise<unknown>);
      }
      return result;
    } catch (error) {
      await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
      throw error;
    }
  };

  const executeSubmittable = async (
    submittable: PgSubmittableQuery,
    queryArgs: unknown[],
  ): Promise<void> => {
    const sqlText = extractRawSqlText(submittable);
    const inTransaction = isClientInTransaction(client);
    const plan = sqlText !== null ? analyzeSqlForTransaction(sqlText, inTransaction) : null;
    const shouldWrapAutocommit = plan?.kind === "autocommit";
    const isTxBatch = plan?.kind === "tx-batch" && sqlText !== null;
    const trailingCb = extractTrailingCallback(queryArgs);

    if (shouldWrapAutocommit) {
      try {
        await (rawQuery(beginAndSetLocalSql) as Promise<unknown>);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        if (trailingCb && !submittable.callback) {
          trailingCb(err);
        } else {
          deliverSubmittableError(submittable, err);
        }
        return;
      }
    }

    const originalText = submittable.text;
    if (
      isTxBatch &&
      (plan.splicePoints.length > 0 || plan.autocommitWraps.length > 0) &&
      typeof submittable.text === "string"
    ) {
      submittable.text = spliceSetLocalIntoTxBatch(
        submittable.text,
        plan.splicePoints,
        plan.autocommitWraps,
        setLocalSql,
      );
    }

    const origReady = submittable.handleReadyForQuery;
    const origError = submittable.handleError;
    const canInterceptHooks = typeof origReady === "function" && typeof origError === "function";

    const finalize = async (
      outcome:
        | { readonly ok: true; readonly con: unknown }
        | { readonly ok: false; readonly err: Error; readonly con: unknown },
    ): Promise<void> => {
      if (isTxBatch && typeof originalText === "string") {
        submittable.text = originalText;
      }

      if (outcome.ok) {
        if (isTxBatch && submittable._results !== undefined) {
          submittable._results = stripInjectedSetResults(
            submittable._results,
            plan.splicePoints,
            plan.autocommitWraps,
          );
        }
        if (
          (plan?.kind === "begin-single" ||
            plan?.kind === "chain-single" ||
            (isTxBatch && plan.needsTrailingSetLocal)) &&
          getClientTransactionStatus(client) === "T"
        ) {
          try {
            await (rawQuery(setLocalSql) as Promise<unknown>);
          } catch (error) {
            if (plan?.kind === "begin-single") {
              await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
            }
            if (canInterceptHooks) {
              origError.call(
                submittable,
                error instanceof Error ? error : new Error(String(error)),
                outcome.con,
              );
            } else {
              deliverSubmittableError(submittable, error);
            }
            return;
          }
        } else if (shouldWrapAutocommit && isClientInTransaction(client)) {
          try {
            await (rawQuery("COMMIT") as Promise<unknown>);
          } catch (error) {
            if (isClientInTransaction(client)) {
              await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
            }
            if (canInterceptHooks) {
              origError.call(
                submittable,
                error instanceof Error ? error : new Error(String(error)),
                outcome.con,
              );
            } else {
              deliverSubmittableError(submittable, error);
            }
            return;
          }
        }

        if (canInterceptHooks) {
          origReady.call(submittable, outcome.con);
        }
        return;
      }

      const errCode = (outcome.err as Error & { code?: unknown }).code;
      if (
        isTxBatch &&
        !inTransaction &&
        (plan.endsInIdle || (plan.hasLeadingAutocommitWrap && errCode === "57014"))
      ) {
        await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
      } else if (shouldWrapAutocommit) {
        await Promise.resolve(rawQuery("ROLLBACK")).catch(() => undefined);
      }

      if (canInterceptHooks) {
        origError.call(submittable, outcome.err, outcome.con);
      }
    };

    if (canInterceptHooks) {
      const outcome = await new Promise<
        | { readonly ok: true; readonly con: unknown }
        | { readonly ok: false; readonly err: Error; readonly con: unknown }
      >((resolve) => {
        let settled = false;
        const restore = () => {
          submittable.handleReadyForQuery = origReady;
          submittable.handleError = origError;
        };
        submittable.handleReadyForQuery = (con: unknown) => {
          if (settled) return;
          settled = true;
          restore();
          resolve({ ok: true, con });
        };
        submittable.handleError = (err: Error, con?: unknown) => {
          if (settled) return;
          settled = true;
          restore();
          resolve({ ok: false, err, con });
        };
        try {
          rawQuery(...queryArgs);
        } catch (error) {
          if (!settled) {
            settled = true;
            restore();
            resolve({
              ok: false,
              err: error instanceof Error ? error : new Error(String(error)),
              con: undefined,
            });
          }
        }
      });
      await finalize(outcome);
      return;
    }

    // Fallback for custom non-pg.Query submittables (e.g. pg-cursor / pg-query-stream)
    await new Promise<void>((resolve) => {
      if (typeof submittable.once !== "function") {
        rawQuery(...queryArgs);
        resolve();
        return;
      }
      let settled = false;
      const onEnd = () => {
        if (settled) return;
        settled = true;
        void finalize({ ok: true, con: undefined }).finally(resolve);
      };
      const onErr = (err: unknown) => {
        if (settled) return;
        settled = true;
        void finalize({
          ok: false,
          err: err instanceof Error ? err : new Error(String(err)),
          con: undefined,
        }).finally(resolve);
      };
      submittable.once("end", onEnd);
      submittable.once("error", onErr);
      rawQuery(...queryArgs);
    });
  };

  (client as unknown as { query: (...args: unknown[]) => unknown }).query =
    function timeoutAwareClientQuery(...args: unknown[]) {
      if (isSubmittable(args[0])) {
        const submittable = args[0] as PgSubmittableQuery;
        const boundArgs = args.map((arg, idx) =>
          idx > 0 && typeof arg === "function"
            ? AsyncLocalStorage.bind(arg as (...cbArgs: unknown[]) => unknown)
            : arg,
        );
        void enqueue(() => executeSubmittable(submittable, boundArgs));
        return submittable;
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
