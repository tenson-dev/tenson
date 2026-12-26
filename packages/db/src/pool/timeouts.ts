const URL_TIMEOUT_PARAMS = [
  "statement_timeout",
  "lock_timeout",
  "idle_in_transaction_session_timeout",
] as const;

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

export function extractAndStripUrlTimeoutParams(connectionString: string): ExtractedUrlTimeouts {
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

export function normalizeTimeoutMs(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed =
    typeof raw === "number" ? raw : typeof raw === "string" ? parsePgDurationMs(raw) : undefined;
  if (parsed === undefined || !Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.trunc(parsed);
}

export interface SessionTimeoutSettings {
  readonly statementTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly idleInTransactionTimeoutMs: number;
}
