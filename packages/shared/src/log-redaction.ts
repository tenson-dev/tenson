// Keep Pino's environment field names out of the isomorphic redaction entry point.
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
