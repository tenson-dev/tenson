export const REDACTED_VALUE = "[REDACTED]" as const;

const SAFE_EXPLICIT_KEYS = new Set(["phonemasked", "maskedphone", "hasphone", "secretprefix"]);

// Exact-match sensitive keys not already covered by SENSITIVE_KEY_SUBSTRINGS.
const SENSITIVE_KEY_EXACT = new Set([
  "encryptionkey",
  "blindindexkey",
  "blindindexsecondarykey",
  "fieldencryptionlegacykeys",
  "smtppass",
  "altchahmackey",
  "otelexporterotlpheaders",
  "sentrydsn",
  "sid",
  "hostsid",
  "totpsecret",
  "recoverycode",
  "recoverycodes",
  "otpauthuri",
  "mfachallenge",
  "mfachallengetoken",
]);

const SENSITIVE_KEY_SUBSTRINGS = [
  "password",
  "secret",
  "token",
  "apikey",
  "privatekey",
  "encryptionkey",
  "authorization",
  "cookie",
  "credential",
  "phone",
  "mobile",
];

function normalizeKeyForRedaction(key: string): string {
  return key.toLowerCase().replace(/[-_.\s]/g, "");
}

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKeyForRedaction(key);
  if (SAFE_EXPLICIT_KEYS.has(normalized)) {
    return false;
  }
  if (SENSITIVE_KEY_EXACT.has(normalized)) {
    return true;
  }
  return SENSITIVE_KEY_SUBSTRINGS.some((fragment) => normalized.includes(fragment));
}

export interface SensitiveKeyValuePairRule {
  keyField: string;
  valueField: string;
}

export const DEFAULT_SENSITIVE_KEY_VALUE_PAIRS: readonly SensitiveKeyValuePairRule[] = [
  { keyField: "configKey", valueField: "configValue" },
];

export interface RedactOptions {
  maxDepth?: number;
  /** Replaces the default check for both property names and keys in key-value pairs. */
  isSensitiveKey?: (key: string) => boolean;
  /**
   * Key-value field pairs where a sensitive `keyField` value causes `valueField` on the same
   * object to be redacted (e.g. `{ configKey: "smtp.password", configValue: "..." }`).
   */
  sensitivePairs?: readonly SensitiveKeyValuePairRule[];
}

/**
 * Recursively redacts sensitive keys (passwords, secrets, tokens, cookies, raw/encrypted phones)
 * from request payloads and Audit Log `before`/`after` snapshots so audit storage never leaks
 * credentials or plaintext PII.
 */
export function redactSensitiveData(value: unknown, options: RedactOptions = {}): unknown {
  const maxDepth = options.maxDepth ?? 12;
  const isSensitive = options.isSensitiveKey ?? isSensitiveKey;
  const sensitivePairs = options.sensitivePairs ?? DEFAULT_SENSITIVE_KEY_VALUE_PAIRS;
  const seen = new WeakSet<object>();

  const walk = (input: unknown, depth: number): unknown => {
    if (input === null || input === undefined) {
      return input;
    }
    if (typeof input !== "object") {
      return input;
    }
    if (input instanceof Date) {
      return input.toISOString();
    }
    if (depth > maxDepth) {
      return "[MAX_DEPTH]";
    }
    if (seen.has(input)) {
      return "[CIRCULAR]";
    }
    seen.add(input);

    if (Array.isArray(input)) {
      return input.map((item) => walk(item, depth + 1));
    }

    const record = input as Record<string, unknown>;
    let redactedPairValues: Set<string> | null = null;
    for (const rule of sensitivePairs) {
      const keyVal = record[rule.keyField];
      if (typeof keyVal === "string" && isSensitive(keyVal)) {
        redactedPairValues ??= new Set();
        redactedPairValues.add(rule.valueField);
      }
    }

    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (entry === undefined) continue;
      // Audit Log 用 null 表示没有覆盖值，脱敏占位符则表示存在敏感值。
      if (entry !== null && (isSensitive(key) || redactedPairValues?.has(key))) {
        result[key] = REDACTED_VALUE;
      } else {
        result[key] = walk(entry, depth + 1);
      }
    }
    return result;
  };

  return walk(value, 0);
}

const QUOTED_KV_PATTERN =
  /(["'])([A-Za-z0-9_.-]{2,64})\1(\s*:\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}\]]+)/g;
const PLAIN_KEY_PATTERN = /\b([A-Za-z][A-Za-z0-9_.-]{1,63})\s*[:=]\s*/g;
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const URI_CREDENTIALS_PATTERN = /(\b[a-z][a-z0-9+.-]*:\/\/)([^/\s:@]*):([^/\s@]+)@/gi;

/**
 * Redacts credentials and sensitive key-value pairs inside free-form text (error messages,
 * stack traces, log summaries) using the shared `isSensitiveKey` catalog as the single source of truth.
 */
export function redactSensitiveText(raw: string): string {
  const text = raw
    .replace(URI_CREDENTIALS_PATTERN, `$1$2:${REDACTED_VALUE}@`)
    .replace(BEARER_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(QUOTED_KV_PATTERN, (match, quote: string, key: string, sep: string) =>
      isSensitiveKey(key) ? `${quote}${key}${quote}${sep}"${REDACTED_VALUE}"` : match,
    );

  // Consume a value only for a sensitive key. Otherwise a prefix such as "Error:"
  // can swallow the following password=... pair in a Worker stack trace.
  const value = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[REDACTED\]|(?:[^\s,;&}\]]|&(?![\w.-]+=))+/y;
  let result = "";
  let cursor = 0;
  for (const match of text.matchAll(PLAIN_KEY_PATTERN)) {
    if (match.index < cursor || !isSensitiveKey(match[1]!)) continue;
    const start = match.index + match[0].length;
    value.lastIndex = start;
    if (!value.test(text)) continue;
    result += text.slice(cursor, start) + REDACTED_VALUE;
    cursor = value.lastIndex;
  }
  return result + text.slice(cursor);
}

/**
 * Normalizes a phone number by removing spaces, hyphens, dots and parentheses.
 * Preserves an optional leading `+` for international E.164 format.
 */
export function normalizePhoneNumber(raw: string): string {
  return raw.replace(/[\s.()-]/g, "");
}

export const PHONE_NUMBER_PATTERN = /^(?:\+[1-9]\d{6,14}|\d{7,15})$/;

export function isValidPhoneNumber(raw: string): boolean {
  return PHONE_NUMBER_PATTERN.test(normalizePhoneNumber(raw));
}

/**
 * Masks the middle digits of a normalized phone number (e.g. `13812348888` -> `138****8888`).
 */
export function maskPhone(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  const normalized = normalizePhoneNumber(rawPhone);
  if (!normalized) return null;

  const hasPlus = normalized.startsWith("+");
  const digits = hasPlus ? normalized.slice(1) : normalized;

  if (digits.length >= 11) {
    const prefixLen = digits.length - 8;
    const prefix = digits.slice(0, prefixLen);
    const suffix = digits.slice(-4);
    return `${hasPlus ? "+" : ""}${prefix}****${suffix}`;
  }
  if (digits.length >= 7) {
    return `${hasPlus ? "+" : ""}${digits.slice(0, 2)}****${digits.slice(-2)}`;
  }
  if (digits.length >= 4) {
    return `${hasPlus ? "+" : ""}${digits.slice(0, 1)}****${digits.slice(-1)}`;
  }
  return "****";
}
