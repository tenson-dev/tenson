import { describe, expect, it } from "vitest";

import { parseApiEnv, parseSeedEnv, parseWorkerEnv } from "../../src/env";

const BASE_API_ENV = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://admin:pass@localhost:5432/tanstack_admin",
  REDIS_URL: "redis://:pass@localhost:6379/0",
  AUTH_SECRET: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6",
  FIELD_ENCRYPTION_KEY: "1111111111111111111111111111111111111111111111111111111111111111",
  S3_ENDPOINT: "http://localhost:9000",
  S3_REGION: "us-east-1",
  S3_BUCKET: "uploads",
  S3_ACCESS_KEY: "ak",
  S3_SECRET_KEY: "sk",
};

describe("Profile-scoped startup environment validation", () => {
  it("uses one HTTP origin for Ollama without credentials or a provider API suffix", () => {
    expect(parseApiEnv(BASE_API_ENV).OLLAMA_BASE_URL).toBe("http://127.0.0.1:11434");
    expect(
      parseApiEnv({ ...BASE_API_ENV, OLLAMA_BASE_URL: "http://host.docker.internal:11434/" })
        .OLLAMA_BASE_URL,
    ).toBe("http://host.docker.internal:11434");
    for (const address of [
      "http://user:pass@localhost:11434",
      "http://localhost:11434/v1",
      "http://localhost:11434?key=demo",
    ]) {
      expect(() => parseApiEnv({ ...BASE_API_ENV, OLLAMA_BASE_URL: address })).toThrow(
        /OLLAMA_BASE_URL/,
      );
    }
  });

  it("keeps trusted model gateways separate from MCP and from non-API processes", () => {
    const env = { ...BASE_API_ENV, AI_MODEL_ALLOWED_HOSTS: "models.internal, 127.0.0.1:11434" };
    expect(parseApiEnv(env)).toMatchObject({
      AI_MODEL_ALLOWED_HOSTS: ["models.internal", "127.0.0.1:11434"],
      AI_MCP_ALLOWED_HOSTS: [],
    });
    expect(parseWorkerEnv(env)).not.toHaveProperty("AI_MODEL_ALLOWED_HOSTS");
    expect(parseSeedEnv(env)).not.toHaveProperty("AI_MODEL_ALLOWED_HOSTS");
    expect(() =>
      parseApiEnv({ ...env, AI_MODEL_ALLOWED_HOSTS: "https://gateway.invalid/v1" }),
    ).toThrow(/AI_MODEL_ALLOWED_HOSTS/);
  });

  it("requires provider credentials only for the enabled API and never passes them to workers", () => {
    expect(parseApiEnv(BASE_API_ENV).AI_ENABLED).toBe(false);
    expect(parseApiEnv(BASE_API_ENV).AI_EVAL_SAMPLE_RATE).toBe(0.1);
    expect(() => parseApiEnv({ ...BASE_API_ENV, AI_EVAL_SAMPLE_RATE: "1.1" })).toThrow(
      /AI_EVAL_SAMPLE_RATE/,
    );
    const enabled = { ...BASE_API_ENV, AI_ENABLED: "true" };
    expect(() => parseApiEnv(enabled)).toThrow(/AI_API_KEY/);
    const input = { ...enabled, AI_API_KEY: "test-key" };
    expect(parseApiEnv(input).AI_ENABLED).toBe(true);
    expect(parseWorkerEnv(input)).not.toHaveProperty("AI_API_KEY");
    expect(parseSeedEnv(input)).not.toHaveProperty("AI_API_KEY");
  });

  it("parses AI_PROVIDER_API and AI_REASONING_EFFORT only for the API profile", () => {
    const defaults = parseApiEnv(BASE_API_ENV);
    expect(defaults.AI_PROVIDER_API).toBe("responses");
    expect(defaults.AI_REASONING_EFFORT).toBeUndefined();

    const blank = parseApiEnv({
      ...BASE_API_ENV,
      AI_PROVIDER_API: "   ",
      AI_REASONING_EFFORT: "",
    });
    expect(blank.AI_PROVIDER_API).toBe("responses");
    expect(blank.AI_REASONING_EFFORT).toBeUndefined();

    const chatCompletions = parseApiEnv({
      ...BASE_API_ENV,
      AI_PROVIDER_API: "chat-completions",
      AI_REASONING_EFFORT: "none",
    });
    expect(chatCompletions.AI_PROVIDER_API).toBe("chat-completions");
    expect(chatCompletions.AI_REASONING_EFFORT).toBe("none");

    for (const effort of ["high", "max"] as const) {
      expect(
        parseApiEnv({
          ...BASE_API_ENV,
          AI_PROVIDER_API: "responses",
          AI_REASONING_EFFORT: effort,
        }),
      ).toMatchObject({
        AI_PROVIDER_API: "responses",
        AI_REASONING_EFFORT: effort,
      });
    }

    expect(() => parseApiEnv({ ...BASE_API_ENV, AI_PROVIDER_API: "completions" })).toThrow(
      /AI_PROVIDER_API/,
    );
    expect(() => parseApiEnv({ ...BASE_API_ENV, AI_REASONING_EFFORT: "extreme" })).toThrow(
      /AI_REASONING_EFFORT/,
    );

    const workerInput = {
      ...BASE_API_ENV,
      AI_PROVIDER_API: "chat-completions",
      AI_REASONING_EFFORT: "low",
    };
    expect(parseWorkerEnv(workerInput)).not.toHaveProperty("AI_PROVIDER_API");
    expect(parseWorkerEnv(workerInput)).not.toHaveProperty("AI_REASONING_EFFORT");
    expect(parseSeedEnv(workerInput)).not.toHaveProperty("AI_PROVIDER_API");
    expect(parseSeedEnv(workerInput)).not.toHaveProperty("AI_REASONING_EFFORT");
  });

  it("keeps agent observer settings exclusive to the API", () => {
    const observers = {
      PHOENIX_COLLECTOR_ENDPOINT: "https://px.test/otel/v1/traces",
      PHOENIX_API_KEY: "px-key",
      LANGFUSE_PUBLIC_KEY: "public-key",
      LANGFUSE_SECRET_KEY: "secret-key",
      LANGFUSE_BASE_URL: "https://lf.test/base",
    };
    const input = { ...BASE_API_ENV, AI_ENABLED: "true", AI_API_KEY: "test-key", ...observers };
    expect(parseApiEnv(input)).toMatchObject(observers);
    const worker = parseWorkerEnv(input);
    for (const field of Object.keys(observers)) expect(worker).not.toHaveProperty(field);
  });

  it.each(["PHOENIX_COLLECTOR_ENDPOINT", "LANGFUSE_BASE_URL"])(
    "rejects credentials, queries and fragments in %s only for the API",
    (field) => {
      for (const url of [
        "https://user@obs.test",
        "https://:pass@obs.test",
        "https://obs.test/path?key=1",
        "https://obs.test/#fragment",
      ]) {
        const input = { ...BASE_API_ENV, [field]: url };
        expect(() => parseApiEnv(input)).toThrow(field);
        expect(parseWorkerEnv(input)).not.toHaveProperty(field);
      }
    },
  );

  it("validates both blind index versions and redacts a malformed secondary secret", () => {
    const input = {
      ...BASE_API_ENV,
      BLIND_INDEX_KEY: "33".repeat(32),
      BLIND_INDEX_KEY_VERSION: "v2",
      BLIND_INDEX_BITS: "13",
      BLIND_INDEX_SECONDARY_KEY: `v1:16:${"44".repeat(32)}`,
      FIELD_CRYPTO_ALLOW_LEGACY_FORMATS: "false",
    };
    for (const parse of [parseApiEnv, parseWorkerEnv]) {
      const ring = parse(input).fieldCryptoKeyRing;
      expect(ring?.blindIndexes.map(({ version, bits }) => [version, bits])).toEqual([
        ["v2", 13],
        ["v1", 16],
      ]);
      expect(ring?.allowLegacyFormats).toBe(false);
      expect(() => parse({ ...input, BLIND_INDEX_KEY_VERSION: "v1" })).toThrow(/different version/);
      expect(() => parse({ ...input, BLIND_INDEX_BITS: "65" })).toThrow(/BLIND_INDEX_BITS/);
      const badSecret = "test-secret-value";
      let message = "";
      try {
        parse({ ...input, BLIND_INDEX_SECONDARY_KEY: `v1:16:${badSecret}` });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("BLIND_INDEX_SECONDARY_KEY");
      expect(message).not.toContain(badSecret);
    }
  });

  it("parses API env with defaults, pre-resolved proxies/CAPTCHA/key ring, and degraded empty mail vars", () => {
    const parsed = parseApiEnv({
      ...BASE_API_ENV,
      TRUSTED_PROXIES: "10.0.0.1, 172.16.0.0/12",
      CAPTCHA_PROVIDER: "turnstile",
      TURNSTILE_SECRET_KEY: "turnstile-secret",
      TURNSTILE_SITE_KEY: "turnstile-site",
      FIELD_ENCRYPTION_KEY_VERSION: "v2",
      FIELD_ENCRYPTION_LEGACY_KEYS:
        "v1:2222222222222222222222222222222222222222222222222222222222222222",
      BLIND_INDEX_KEY: "3333333333333333333333333333333333333333333333333333333333333333",
      MAIL_PROVIDER: "",
      SMTP_PORT: "",
      SMTP_SECURE: "",
    });

    expect(parsed.API_PORT).toBe(3001);
    expect(parsed.NODE_ENV).toBe("development");
    expect(parsed.S3_FORCE_PATH_STYLE).toBe(true);
    expect(parsed.trustedOrigins).toEqual(["http://localhost:3000"]);
    expect(parsed.CORS_ALLOWED_ORIGINS).toEqual([]);
    expect(parsed.trustedProxies).toEqual(["10.0.0.1", "172.16.0.0/12"]);
    expect(parsed.captcha).toEqual({
      server: { provider: "cloudflare-turnstile", secretKey: "turnstile-secret" },
      publicConfig: { provider: "cloudflare-turnstile", siteKey: "turnstile-site" },
    });
    expect(parsed.fieldCryptoKeyRing.currentVersion).toBe("v2");
    expect("v1" in parsed.fieldCryptoKeyRing.keys).toBe(true);
    expect(parsed.MAIL_PROVIDER).toBe("none");
    expect(parsed.SMTP_PORT).toBe(587);
    expect(parsed.SMTP_SECURE).toBe(false);
    expect(parsed.JOB_ALERT_EMAIL_TO).toBe("");
    expect(parsed.LOG_LEVEL).toBe("info");
    expect(parsed.OTEL_SERVICE_NAME).toBe("tanstack-admin-api");
    expect(parsed.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(parsed.OTEL_EXPORTER_OTLP_HEADERS).toBe("");
    expect(parsed.SLOW_SQL_THRESHOLD_MS).toBe(500);
    expect(parsed.SYNC_EXPORT_MAX_ROWS).toBe(5000);
    expect(parsed.SENTRY_DSN).toBeUndefined();
    expect(parsed.SENTRY_ENVIRONMENT).toBeUndefined();
    expect(parsed.SENTRY_RELEASE).toBeUndefined();
    expect(parsed.SENTRY_TRACES_SAMPLE_RATE).toBe(0);
  });

  it("resolves all CAPTCHA modes without exposing private keys in public configuration", () => {
    const hmacKey = "a".repeat(32);
    expect(
      parseApiEnv({ ...BASE_API_ENV, CAPTCHA_PROVIDER: "altcha", ALTCHA_HMAC_KEY: hmacKey })
        .captcha,
    ).toEqual({
      server: { provider: "altcha", hmacKey },
      publicConfig: { provider: "altcha", siteKey: null },
    });
    expect(
      parseApiEnv({
        ...BASE_API_ENV,
        CAPTCHA_PROVIDER: "none",
        TURNSTILE_SITE_KEY: "site-key",
        TURNSTILE_SECRET_KEY: "unused-secret",
      }).captcha,
    ).toEqual({
      server: null,
      publicConfig: { provider: "none", siteKey: null },
    });
    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        CAPTCHA_PROVIDER: "turnstile",
        TURNSTILE_SECRET_KEY: "secret-key",
      }),
    ).toThrow(/TURNSTILE_SITE_KEY/);
  });

  it("leaves Locale and Time Zone out of infrastructure environment profiles", () => {
    const input = {
      ...BASE_API_ENV,
      APP_DEFAULT_LOCALE: "invalid",
      APP_DEFAULT_TIMEZONE: "invalid",
    };
    for (const profile of [parseApiEnv(input), parseWorkerEnv(input)]) {
      expect(profile).not.toHaveProperty("APP_DEFAULT_LOCALE");
      expect(profile).not.toHaveProperty("APP_DEFAULT_TIMEZONE");
    }
  });

  it("normalizes HTTP origins and removes duplicates across APP_URL and TRUSTED_ORIGINS", () => {
    const env = parseApiEnv({
      ...BASE_API_ENV,
      APP_URL: "https://admin.example.com:443/workbench",
      TRUSTED_ORIGINS:
        " https://ADMIN.example.com/ , http://127.0.0.1:3000, https://sso.example.com/ ",
    });

    expect(env.APP_URL).toBe("https://admin.example.com:443/workbench");
    expect(env.trustedOrigins).toEqual([
      "https://admin.example.com",
      "http://127.0.0.1:3000",
      "https://sso.example.com",
    ]);
  });

  it("accepts explicit HTTP(S) CORS origins independently of Cookie Session trust", () => {
    const parsed = parseApiEnv({
      ...BASE_API_ENV,
      CORS_ALLOWED_ORIGINS: "https://APP.example.com:443/, http://localhost:4200",
    });
    expect(parsed.CORS_ALLOWED_ORIGINS).toEqual([
      "https://app.example.com",
      "http://localhost:4200",
    ]);
    expect(parsed.trustedOrigins).toEqual(["http://localhost:3000"]);
    for (const origin of [
      "*",
      "https://*.example.com",
      "https://example.com/path",
      "file:///tmp",
      "null",
    ]) {
      expect(() => parseApiEnv({ ...BASE_API_ENV, CORS_ALLOWED_ORIGINS: origin })).toThrow(
        /CORS_ALLOWED_ORIGINS/,
      );
    }
  });

  it("rejects invalid APP_URL and additional origins", () => {
    expect(() => parseApiEnv({ ...BASE_API_ENV, APP_URL: "file:///tmp/admin" })).toThrow(/APP_URL/);
    expect(() =>
      parseApiEnv({ ...BASE_API_ENV, TRUSTED_ORIGINS: "https://admin.example.com,not-a-url" }),
    ).toThrow(/TRUSTED_ORIGINS/);
    expect(() =>
      parseApiEnv({ ...BASE_API_ENV, TRUSTED_ORIGINS: "ftp://admin.example.com" }),
    ).toThrow(/TRUSTED_ORIGINS/);
  });

  it("requires a strong AUTH_SECRET for API and rejects the production placeholder", () => {
    expect(() => parseApiEnv({ ...BASE_API_ENV, AUTH_SECRET: undefined })).toThrow(/AUTH_SECRET/);
    expect(() => parseApiEnv({ ...BASE_API_ENV, AUTH_SECRET: "short-key" })).toThrow(/AUTH_SECRET/);
    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        NODE_ENV: "production",
        CAPTCHA_PROVIDER: "none",
        BLIND_INDEX_KEY: "3333333333333333333333333333333333333333333333333333333333333333",
        AUTH_SECRET: "replace_with_at_least_32_chars_random_secret_dev_only",
      }),
    ).toThrow(/AUTH_SECRET.*placeholder/);
  });

  it("parses observability and SYNC_EXPORT_MAX_ROWS overrides for API and Worker", () => {
    const apiEnv = parseApiEnv({
      ...BASE_API_ENV,
      LOG_LEVEL: "debug",
      OTEL_SERVICE_NAME: "custom-api",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
      OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer secret-token",
      SLOW_SQL_THRESHOLD_MS: "250",
      SYNC_EXPORT_MAX_ROWS: "1",
      SENTRY_DSN: "https://public@example.ingest.sentry.io/1",
      SENTRY_ENVIRONMENT: "staging",
      SENTRY_RELEASE: "v1.2.3",
      SENTRY_TRACES_SAMPLE_RATE: "0.25",
    });

    expect(apiEnv.LOG_LEVEL).toBe("debug");
    expect(apiEnv.OTEL_SERVICE_NAME).toBe("custom-api");
    expect(apiEnv.OTEL_EXPORTER_OTLP_ENDPOINT).toBe("http://127.0.0.1:4318");
    expect(apiEnv.OTEL_EXPORTER_OTLP_HEADERS).toBe("authorization=Bearer secret-token");
    expect(apiEnv.SLOW_SQL_THRESHOLD_MS).toBe(250);
    expect(apiEnv.SYNC_EXPORT_MAX_ROWS).toBe(1);
    expect(apiEnv.SENTRY_DSN).toBe("https://public@example.ingest.sentry.io/1");
    expect(apiEnv.SENTRY_ENVIRONMENT).toBe("staging");
    expect(apiEnv.SENTRY_RELEASE).toBe("v1.2.3");
    expect(apiEnv.SENTRY_TRACES_SAMPLE_RATE).toBe(0.25);

    const workerEnv = parseWorkerEnv({
      NODE_ENV: "development",
      DATABASE_URL: BASE_API_ENV.DATABASE_URL,
      REDIS_URL: BASE_API_ENV.REDIS_URL,
      OTEL_EXPORTER_OTLP_ENDPOINT: "",
      SLOW_SQL_THRESHOLD_MS: "1200",
      SENTRY_DSN: "https://public@example.ingest.sentry.io/2",
      SENTRY_RELEASE: "worker-sha",
    });

    expect(workerEnv.LOG_LEVEL).toBe("info");
    expect(workerEnv.OTEL_SERVICE_NAME).toBe("tanstack-admin-worker");
    expect(workerEnv.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(workerEnv.SLOW_SQL_THRESHOLD_MS).toBe(1200);
    expect(workerEnv.SENTRY_DSN).toBe("https://public@example.ingest.sentry.io/2");
    expect(workerEnv.SENTRY_RELEASE).toBe("worker-sha");
    expect(workerEnv.SENTRY_TRACES_SAMPLE_RATE).toBe(0);

    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        SENTRY_DSN: "not-a-valid-dsn",
      }),
    ).toThrow(/SENTRY_DSN/);

    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        OTEL_EXPORTER_OTLP_ENDPOINT: "not-a-url",
      }),
    ).toThrow(/OTEL_EXPORTER_OTLP_ENDPOINT/);

    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        SYNC_EXPORT_MAX_ROWS: "0",
      }),
    ).toThrow(/SYNC_EXPORT_MAX_ROWS/);
  });

  it("rejects missing vars, invalid proxies, missing ALTCHA key, production placeholders, and never echoes secrets", () => {
    expect(() => parseApiEnv({})).toThrow(/DATABASE_URL/);
    expect(() =>
      parseApiEnv({ ...BASE_API_ENV, TRUSTED_PROXIES: "127.0.0.1/33,not-a-cidr" }),
    ).toThrow(/TRUSTED_PROXIES/);
    expect(() => parseApiEnv({ ...BASE_API_ENV, CAPTCHA_PROVIDER: "altcha" })).toThrow(
      /ALTCHA_HMAC_KEY/,
    );
    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        NODE_ENV: "production",
        CAPTCHA_PROVIDER: "turnstile",
        BLIND_INDEX_KEY: "3333333333333333333333333333333333333333333333333333333333333333",
      }),
    ).toThrow(/TURNSTILE_SECRET_KEY/);

    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        NODE_ENV: "production",
        CAPTCHA_PROVIDER: "none",
        FIELD_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        BLIND_INDEX_KEY: "3333333333333333333333333333333333333333333333333333333333333333",
      }),
    ).toThrow(/placeholder/i);

    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        NODE_ENV: "production",
        CAPTCHA_PROVIDER: "none",
      }),
    ).toThrow(/BLIND_INDEX_KEY/);

    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        FIELD_ENCRYPTION_KEY_VERSION: "v2",
        FIELD_ENCRYPTION_LEGACY_KEYS:
          "v1:2222222222222222222222222222222222222222222222222222222222222222",
      }),
    ).toThrow(/BLIND_INDEX_KEY/);

    const leakedSecret = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
    let caughtMessage = "";
    try {
      parseApiEnv({
        ...BASE_API_ENV,
        FIELD_ENCRYPTION_LEGACY_KEYS: leakedSecret,
      });
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }
    expect(caughtMessage).toContain("FIELD_ENCRYPTION_LEGACY_KEYS");
    expect(caughtMessage).not.toContain(leakedSecret);
  });

  it("parses isolated Worker env without requiring Auth, Turnstile, Field Crypto, or S3 secrets", () => {
    const workerEnv = parseWorkerEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://admin:pass@localhost:5432/tanstack_admin",
      REDIS_URL: "redis://:pass@localhost:6379/0",
      MAIL_PROVIDER: "",
      SMTP_PORT: "",
    });
    expect(workerEnv.NODE_ENV).toBe("production");
    expect(workerEnv.AUTH_SECRET).toBeUndefined();
    expect(workerEnv.APP_URL).toBeUndefined();
    expect(workerEnv.MAIL_PROVIDER).toBe("none");
    expect(workerEnv.SMTP_PORT).toBe(587);
    expect(workerEnv.storage).toBeUndefined();
    expect(workerEnv.fieldCryptoKeyRing).toBeUndefined();
  });

  it("treats blank storage and encryption settings as absent only for Worker", () => {
    const blank = {
      ...BASE_API_ENV,
      FIELD_ENCRYPTION_KEY: "",
      FIELD_ENCRYPTION_KEY_VERSION: " ",
      S3_ENDPOINT: "",
      S3_REGION: " ",
      S3_BUCKET: "",
      S3_ACCESS_KEY: "",
      S3_SECRET_KEY: "",
    };
    const worker = parseWorkerEnv(blank);
    expect(worker.storage).toBeUndefined();
    expect(worker.fieldCryptoKeyRing).toBeUndefined();
    expect(worker.FIELD_ENCRYPTION_KEY_VERSION).toBe("v1");
    expect(() => parseApiEnv(blank)).toThrow(/FIELD_ENCRYPTION_KEY/);
    expect(() => parseApiEnv(blank)).toThrow(/S3_ENDPOINT/);
    expect(() => parseWorkerEnv({ ...blank, S3_BUCKET: "uploads" })).toThrow(/S3_ENDPOINT/);
  });

  it("only enables ClamAV for an explicit host and requires storage on scanning Workers", () => {
    for (const parse of [parseApiEnv, parseWorkerEnv]) {
      expect(parse({ ...BASE_API_ENV, CLAMAV_HOST: "" }).CLAMAV_HOST).toBeUndefined();
      const env = parse({ ...BASE_API_ENV, CLAMAV_HOST: "clamd" });
      expect(env.CLAMAV_HOST).toBe("clamd");
      expect(env.CLAMAV_PORT).toBe(3310);
      expect(() => parse({ ...BASE_API_ENV, CLAMAV_PORT: "65536" })).toThrow(/CLAMAV_PORT/);
    }
    expect(() =>
      parseWorkerEnv({
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
        REDIS_URL: BASE_API_ENV.REDIS_URL,
        CLAMAV_HOST: "clamd",
      }),
    ).toThrow(/S3_ENDPOINT/);
  });

  it("keeps the public S3 signing endpoint optional on both API and Worker", () => {
    for (const parse of [parseApiEnv, parseWorkerEnv]) {
      const url = "https://files.example.com";
      expect(parse({ ...BASE_API_ENV, S3_PUBLIC_ENDPOINT: url }).storage?.publicEndpoint).toBe(url);
      expect(
        parse({ ...BASE_API_ENV, S3_PUBLIC_ENDPOINT: "" }).storage?.publicEndpoint,
      ).toBeUndefined();
      expect(() => parse({ ...BASE_API_ENV, S3_PUBLIC_ENDPOINT: "invalid" })).toThrow(
        /S3_PUBLIC_ENDPOINT/,
      );
    }
  });

  it("parses optional S3 storage and Field Crypto key ring on Worker env when provided", () => {
    const workerEnv = parseWorkerEnv({
      NODE_ENV: "development",
      DATABASE_URL: BASE_API_ENV.DATABASE_URL,
      REDIS_URL: BASE_API_ENV.REDIS_URL,
      FIELD_ENCRYPTION_KEY: BASE_API_ENV.FIELD_ENCRYPTION_KEY,
      S3_ENDPOINT: BASE_API_ENV.S3_ENDPOINT,
      S3_REGION: BASE_API_ENV.S3_REGION,
      S3_BUCKET: BASE_API_ENV.S3_BUCKET,
      S3_ACCESS_KEY: BASE_API_ENV.S3_ACCESS_KEY,
      S3_SECRET_KEY: BASE_API_ENV.S3_SECRET_KEY,
    });
    expect(workerEnv.storage?.bucket).toBe("uploads");
    expect(workerEnv.fieldCryptoKeyRing?.currentVersion).toBe("v1");

    expect(() =>
      parseWorkerEnv({
        NODE_ENV: "development",
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
        REDIS_URL: BASE_API_ENV.REDIS_URL,
        S3_ENDPOINT: BASE_API_ENV.S3_ENDPOINT,
      }),
    ).toThrow(/S3_BUCKET/);
  });

  it("parses Seed env with Zod-validated superAdmin defaults and enforces production password", () => {
    const devSeed = parseSeedEnv({
      DATABASE_URL: BASE_API_ENV.DATABASE_URL,
    });
    expect(devSeed.superAdmin).toEqual({
      username: "admin",
      email: "admin@example.com",
      password: "Aa123456!",
      name: "超级管理员",
    });

    expect(() =>
      parseSeedEnv({
        NODE_ENV: "production",
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
      }),
    ).toThrow(/SEED_SUPER_ADMIN_PASSWORD/);

    expect(() =>
      parseSeedEnv({
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
        SEED_SUPER_ADMIN_EMAIL: "not-an-email",
      }),
    ).toThrow(/SEED_SUPER_ADMIN_EMAIL/);

    expect(
      parseSeedEnv({
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
        SEED_SUPER_ADMIN_USERNAME: "  Super.User-01  ",
      }).superAdmin.username,
    ).toBe("super.user-01");

    for (const username of ["ad", "admin user", "x".repeat(31)]) {
      expect(() =>
        parseSeedEnv({
          DATABASE_URL: BASE_API_ENV.DATABASE_URL,
          SEED_SUPER_ADMIN_USERNAME: username,
        }),
      ).toThrow(/SEED_SUPER_ADMIN_USERNAME/);
    }

    expect(() =>
      parseSeedEnv({
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
        SEED_SUPER_ADMIN_PASSWORD: "x".repeat(129),
      }),
    ).toThrow(/SEED_SUPER_ADMIN_PASSWORD/);
  });

  it("resolves database pool capacity, timeouts, SSL options, and HTTP timeouts by process role", () => {
    const apiEnv = parseApiEnv({
      ...BASE_API_ENV,
      API_HOST: "127.0.0.1",
      HTTP_HEADERS_TIMEOUT_MS: "45000",
      HTTP_KEEP_ALIVE_TIMEOUT_MS: "70000",
      HTTP_REQUEST_TIMEOUT_MS: "90000",
      DB_POOL_MAX: "25",
      DB_POOL_MIN: "3",
      DB_STATEMENT_TIMEOUT_MS: "15000",
      DB_LOCK_TIMEOUT_MS: "5000",
      DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: "30000",
      DB_SSL_MODE: "verify-full",
      DB_SSL_CA: "-----BEGIN CERTIFICATE-----\\nTEST\\n-----END CERTIFICATE-----",
    });

    expect(apiEnv.API_HOST).toBe("127.0.0.1");
    expect(apiEnv.HTTP_HEADERS_TIMEOUT_MS).toBe(45_000);
    expect(apiEnv.HTTP_KEEP_ALIVE_TIMEOUT_MS).toBe(70_000);
    expect(apiEnv.HTTP_REQUEST_TIMEOUT_MS).toBe(90_000);
    expect(apiEnv.dbPool).toMatchObject({
      max: 25,
      min: 3,
      statement_timeout: 15_000,
      lock_timeout: 5_000,
      idle_in_transaction_session_timeout: 30_000,
      ssl: {
        rejectUnauthorized: true,
        ca: "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----",
      },
    });

    const workerEnv = parseWorkerEnv({
      DATABASE_URL: BASE_API_ENV.DATABASE_URL,
      REDIS_URL: BASE_API_ENV.REDIS_URL,
      DB_POOL_MAX: "25",
      DB_WORKER_POOL_MAX: "8",
      DB_SSL_MODE: "disable",
    });
    expect(workerEnv.dbPool.max).toBe(8);
    expect(workerEnv.dbPool.ssl).toBe(false);

    expect(() =>
      parseApiEnv({
        ...BASE_API_ENV,
        DATABASE_URL: "postgresql://admin:pass@db.example.test:5432/app?sslmode=require",
        DB_SSL_MODE: "disable",
      }),
    ).toThrow(/Conflicting database TLS configuration/i);

    expect(() =>
      parseWorkerEnv({
        DATABASE_URL: "postgresql://admin:pass@db.example.test:5432/app?sslmode=disable",
        REDIS_URL: BASE_API_ENV.REDIS_URL,
        DB_SSL_MODE: "verify-full",
      }),
    ).toThrow(/Conflicting database TLS configuration/i);
  });
});
