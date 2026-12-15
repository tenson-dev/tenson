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

export const SENSITIVE_LOG_FIELDS = [
  "password",
  "newPassword",
  "currentPassword",
  "oldPassword",
  "secret",
  "secretKey",
  "signingSecret",
  "webhookSecret",
  "token",
  "sessionToken",
  "accessToken",
  "refreshToken",
  "apiKey",
  "privateKey",
  "authorization",
  "cookie",
  "set-cookie",
  "sid",
  "__Host-sid",
  "totpSecret",
  "recoveryCode",
  "recoveryCodes",
  "otpauthUri",
  "x-api-key",
  "credential",
  "encryptionKey",
  "blindIndexKey",
  "phone",
  "mobile",
  "FIELD_ENCRYPTION_KEY",
  "FIELD_ENCRYPTION_LEGACY_KEYS",
  "BLIND_INDEX_KEY",
  "BLIND_INDEX_SECONDARY_KEY",
  "AUTH_SECRET",
  "S3_SECRET_KEY",
  "SMTP_PASS",
  "RESEND_API_KEY",
  "TURNSTILE_SECRET_KEY",
  "ALTCHA_HMAC_KEY",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "SENTRY_DSN",
] as const;

const IDENTIFIER_KEY_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function formatRedactPath(prefix: string, field: string): string {
  if (IDENTIFIER_KEY_PATTERN.test(field)) {
    return prefix ? `${prefix}.${field}` : field;
  }
  return `${prefix}[${JSON.stringify(field)}]`;
}

export const PINO_REDACT_PATHS: readonly string[] = Array.from(
  new Set([
    ...SENSITIVE_LOG_FIELDS.flatMap((field) => [
      formatRedactPath("", field),
      formatRedactPath("*", field),
      formatRedactPath("*.*", field),
      formatRedactPath("body", field),
      formatRedactPath("payload", field),
    ]),
    "req.headers.authorization",
    "req.headers.cookie",
    'req.headers["set-cookie"]',
    'req.headers["x-api-key"]',
    'res.headers["set-cookie"]',
    "headers.authorization",
    "headers.cookie",
    'headers["set-cookie"]',
    'headers["x-api-key"]',
    "err.config.headers.authorization",
    "err.config.headers.cookie",
    'err.config.headers["x-api-key"]',
  ]),
);

function normalizeKeyForRedaction(key: string): string {
  return key.toLowerCase().replace(/[-_.\s]/g, "");
}

export function isSensitiveKey(key: string): boolean {
  // The exact built-in policy key stores the public password length threshold.
  if (key === "sys.user.initPasswordMinLength") return false;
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
      if (typeof keyVal === "string" && isSensitiveKey(keyVal)) {
        redactedPairValues ??= new Set();
        redactedPairValues.add(rule.valueField);
      }
    }

    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      if (entry === undefined) continue;
      if (isSensitiveKey(key) || redactedPairValues?.has(key)) {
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
// Formatters can receive an already sanitized error, so consume the full redaction marker.
const PLAIN_KV_PATTERN =
  /\b([A-Za-z][A-Za-z0-9_.-]{1,63})(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\[REDACTED\]|[^\s,;}\]]+)/g;
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const URI_CREDENTIALS_PATTERN = /(\b[a-z][a-z0-9+.-]*:\/\/)([^/\s:@]*):([^/\s@]+)@/gi;

/**
 * Redacts credentials and sensitive key-value pairs inside free-form text (error messages,
 * stack traces, log summaries) using the shared `isSensitiveKey` catalog as the single source of truth.
 */
export function redactSensitiveText(raw: string): string {
  return raw
    .replace(URI_CREDENTIALS_PATTERN, `$1$2:${REDACTED_VALUE}@`)
    .replace(BEARER_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(QUOTED_KV_PATTERN, (match, quote: string, key: string, sep: string) =>
      isSensitiveKey(key) ? `${quote}${key}${quote}${sep}"${REDACTED_VALUE}"` : match,
    )
    .replace(PLAIN_KV_PATTERN, (match, key: string, sep: string) =>
      isSensitiveKey(key) ? `${key}${sep}${REDACTED_VALUE}` : match,
    );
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
