import { existsSync, readFileSync } from "node:fs";
import type { ConnectionOptions as TlsConnectionOptions } from "node:tls";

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

export function readTlsPem(pemOrPath: string): string {
  return pemOrPath.includes("-----BEGIN")
    ? pemOrPath.replaceAll("\\n", "\n")
    : existsSync(pemOrPath)
      ? readFileSync(pemOrPath, "utf8")
      : pemOrPath;
}

export function stripUrlSslParams(connectionString: string): string {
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
