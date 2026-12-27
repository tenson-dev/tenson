import {
  isSensitiveKey,
  isValidPhoneNumber,
  maskPhone,
  normalizePhoneNumber,
  REDACTED_VALUE,
  redactSensitiveData,
  redactSensitiveText,
} from "@tenson/shared";
import { PINO_REDACT_PATHS, SENSITIVE_LOG_FIELDS } from "@tenson/shared/log-redaction";
import { isSensitiveConfigKey } from "@tenson/shared/settings";
import { describe, expect, it } from "vitest";

describe("Spec 05-01 — Sensitive data redaction & phone normalization/masking", () => {
  it("recursively redacts nested objects, arrays, and variant key spellings while preserving phoneMasked", () => {
    const payload = {
      username: "alice",
      password: "SuperSecretPassword123!",
      nested: {
        new_password: "NextPassword456!",
        accessToken: "jwt.payload.sig",
        "Set-Cookie": "session=abc",
        phone: "13812348888",
        phoneEncrypted: "v1:iv:tag:ct",
        phoneHash: "abcdef",
        phoneMasked: "138****8888",
      },
      items: [
        { authorization: "Bearer xyz", name: "keep-me" },
        { client_secret: "shhh", deptId: 3 },
      ],
    };

    expect(redactSensitiveData(payload)).toEqual({
      username: "alice",
      password: REDACTED_VALUE,
      nested: {
        new_password: REDACTED_VALUE,
        accessToken: REDACTED_VALUE,
        "Set-Cookie": REDACTED_VALUE,
        phone: REDACTED_VALUE,
        phoneEncrypted: REDACTED_VALUE,
        phoneHash: REDACTED_VALUE,
        phoneMasked: "138****8888",
      },
      items: [
        { authorization: REDACTED_VALUE, name: "keep-me" },
        { client_secret: REDACTED_VALUE, deptId: 3 },
      ],
    });
  });

  it("handles circular references safely without throwing", () => {
    const cyclic: Record<string, unknown> = { secret: "top-secret", label: "node" };
    cyclic.self = cyclic;

    expect(redactSensitiveData(cyclic)).toEqual({
      secret: REDACTED_VALUE,
      label: "node",
      self: "[CIRCULAR]",
    });
  });

  it("normalizes, validates, and masks domestic and international phone numbers", () => {
    expect(isSensitiveKey("phoneMasked")).toBe(false);
    expect(isSensitiveKey("phone")).toBe(true);
    expect(isSensitiveKey("contactPhone")).toBe(true);
    expect(isSensitiveKey("aws.api.key")).toBe(true);
    expect(isSensitiveKey("jwt.private.key")).toBe(true);
    expect(normalizePhoneNumber(" 138-1234-8888 ")).toBe("13812348888");
    expect(normalizePhoneNumber("+86 (138) 1234-8888")).toBe("+8613812348888");
    expect(isValidPhoneNumber("13812348888")).toBe(true);
    expect(isValidPhoneNumber("abc-123")).toBe(false);
    expect(maskPhone("13812348888")).toBe("138****8888");
    expect(maskPhone("+8613812348888")).toBe("+86138****8888");
    expect(maskPhone("1234567")).toBe("12****67");
    expect(maskPhone(null)).toBeNull();
  });

  it("redacts sensitive key-value pairs using default configKey/configValue and custom sensitivePairs rules", () => {
    expect(
      redactSensitiveData({
        configKey: "smtp.api_secret",
        configValue: "super-secret-smtp-value",
        name: "SMTP Secret",
      }),
    ).toEqual({
      configKey: "smtp.api_secret",
      configValue: REDACTED_VALUE,
      name: "SMTP Secret",
    });

    expect(
      redactSensitiveData({
        configKey: "site.title",
        configValue: "Tenson",
      }),
    ).toEqual({
      configKey: "site.title",
      configValue: "Tenson",
    });

    expect(
      redactSensitiveData(
        {
          envName: "DATABASE_PASSWORD",
          envValue: "pg-pass-123",
        },
        {
          sensitivePairs: [{ keyField: "envName", valueField: "envValue" }],
        },
      ),
    ).toEqual({
      envName: "DATABASE_PASSWORD",
      envValue: REDACTED_VALUE,
    });
  });

  it("preserves null for a removed override while redacting every supplied sensitive value", () => {
    const key = "billing.connection";
    const payload = { before: { [key]: "private" }, after: { [key]: null } };
    expect(redactSensitiveData(payload, { isSensitiveKey: (name) => name === key })).toEqual({
      before: { [key]: REDACTED_VALUE },
      after: { [key]: null },
    });
    expect(redactSensitiveData({ password: "", token: false, secret: 0 })).toEqual({
      password: REDACTED_VALUE,
      token: REDACTED_VALUE,
      secret: REDACTED_VALUE,
    });
  });

  it("preserves password policy diffs only with the System Config sensitivity predicate", () => {
    const minimum = "sys.user.initPasswordMinLength";
    const history = "sys.user.passwordHistory";
    const snapshot = { configKey: history, configValue: "5" };
    const payload = {
      before: { [minimum]: 8, [history]: 0 },
      after: { [minimum]: 12, [history]: 5 },
      configs: [snapshot, { configKey: "custom.api_password", configValue: "private" }],
      password: "private",
    };

    expect(redactSensitiveData(payload)).toMatchObject({
      before: { [minimum]: REDACTED_VALUE, [history]: REDACTED_VALUE },
      configs: [{ ...snapshot, configValue: REDACTED_VALUE }, { configValue: REDACTED_VALUE }],
    });
    expect(redactSensitiveData(payload, { isSensitiveKey: isSensitiveConfigKey })).toEqual({
      before: payload.before,
      after: payload.after,
      configs: [snapshot, { configKey: "custom.api_password", configValue: REDACTED_VALUE }],
      password: REDACTED_VALUE,
    });
  });

  it("redacts a credential immediately after an error prefix in a stack trace", () => {
    expect(redactSensitiveText("Error: password=private\n    at worker")).toBe(
      `Error: password=${REDACTED_VALUE}\n    at worker`,
    );
  });

  it("redacts inline credentials, JSON sensitive fields, Bearer tokens, and URI passwords in free-form text", () => {
    const raw =
      'Failed connect redis://:redis_secret@127.0.0.1:6379 postgres://admin:pg_pass@db/app {"password": "json_secret", "name": "ok"} Authorization: Bearer tok.123.xyz api_key=key_999';
    const redacted = redactSensitiveText(raw);

    expect(redacted).not.toContain("redis_secret");
    expect(redacted).not.toContain("pg_pass");
    expect(redacted).not.toContain("json_secret");
    expect(redacted).not.toContain("tok.123.xyz");
    expect(redacted).not.toContain("key_999");
    expect(redacted).toContain('"name": "ok"');
    expect(redacted).toContain(REDACTED_VALUE);
    expect(redactSensitiveText(redacted)).toBe(redacted);
  });

  it("exports canonical SENSITIVE_LOG_FIELDS and PINO_REDACT_PATHS covering env secrets and HTTP headers", () => {
    expect(SENSITIVE_LOG_FIELDS).toContain("password");
    expect(SENSITIVE_LOG_FIELDS).toContain("authorization");
    expect(SENSITIVE_LOG_FIELDS).toContain("set-cookie");
    expect(SENSITIVE_LOG_FIELDS).toContain("AUTH_SECRET");
    expect(SENSITIVE_LOG_FIELDS).toContain("SMTP_PASS");
    expect(SENSITIVE_LOG_FIELDS).toContain("OTEL_EXPORTER_OTLP_HEADERS");
    expect(SENSITIVE_LOG_FIELDS).toContain("SENTRY_DSN");

    expect(PINO_REDACT_PATHS).toContain("password");
    expect(PINO_REDACT_PATHS).toContain("*.password");
    expect(PINO_REDACT_PATHS).toContain("*.*.password");
    expect(PINO_REDACT_PATHS).toContain("body.password");
    expect(PINO_REDACT_PATHS).toContain("payload.password");
    expect(PINO_REDACT_PATHS).toContain("req.headers.authorization");
    expect(PINO_REDACT_PATHS).toContain('req.headers["set-cookie"]');
    expect(PINO_REDACT_PATHS).toContain('res.headers["set-cookie"]');
    expect(PINO_REDACT_PATHS).toContain("err.config.headers.authorization");

    for (const field of SENSITIVE_LOG_FIELDS) {
      expect(isSensitiveKey(field), `Expected isSensitiveKey(${field}) to be true`).toBe(true);
    }
  });
});
