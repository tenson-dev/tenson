import { describe, expect, it } from "vitest";

import { parseApiEnv, parseSeedEnv, parseWorkerEnv } from "./env";

const BASE_API_ENV = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://admin:pass@localhost:5432/tanstack_admin",
  REDIS_URL: "redis://:pass@localhost:6379/0",
  BETTER_AUTH_SECRET: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6",
  BETTER_AUTH_URL: "http://localhost:3000",
  FIELD_ENCRYPTION_KEY: "1111111111111111111111111111111111111111111111111111111111111111",
  S3_ENDPOINT: "http://localhost:9000",
  S3_REGION: "us-east-1",
  S3_BUCKET: "uploads",
  S3_ACCESS_KEY: "ak",
  S3_SECRET_KEY: "sk",
};

describe("Profile-scoped startup environment validation", () => {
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
  });

  it("rejects missing vars, invalid proxies, reserved altcha, production placeholders, and never echoes secrets", () => {
    expect(() => parseApiEnv({})).toThrow(/DATABASE_URL/);
    expect(() =>
      parseApiEnv({ ...BASE_API_ENV, TRUSTED_PROXIES: "127.0.0.1/33,not-a-cidr" }),
    ).toThrow(/TRUSTED_PROXIES/);
    expect(() => parseApiEnv({ ...BASE_API_ENV, CAPTCHA_PROVIDER: "altcha" })).toThrow(
      /CAPTCHA_PROVIDER/,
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
    expect(workerEnv.MAIL_PROVIDER).toBe("none");
    expect(workerEnv.SMTP_PORT).toBe(587);
    expect(workerEnv.storage).toBeUndefined();
    expect(workerEnv.fieldCryptoKeyRing).toBeUndefined();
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
      REDIS_URL: BASE_API_ENV.REDIS_URL,
      BETTER_AUTH_SECRET: BASE_API_ENV.BETTER_AUTH_SECRET,
      BETTER_AUTH_URL: BASE_API_ENV.BETTER_AUTH_URL,
    });
    expect(devSeed.superAdmin).toEqual({
      username: "admin",
      email: "admin@example.com",
      password: "Admin123!",
      name: "超级管理员",
    });

    expect(() =>
      parseSeedEnv({
        NODE_ENV: "production",
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
        REDIS_URL: BASE_API_ENV.REDIS_URL,
        BETTER_AUTH_SECRET: BASE_API_ENV.BETTER_AUTH_SECRET,
        BETTER_AUTH_URL: BASE_API_ENV.BETTER_AUTH_URL,
      }),
    ).toThrow(/SEED_SUPER_ADMIN_PASSWORD/);

    expect(() =>
      parseSeedEnv({
        DATABASE_URL: BASE_API_ENV.DATABASE_URL,
        REDIS_URL: BASE_API_ENV.REDIS_URL,
        BETTER_AUTH_SECRET: BASE_API_ENV.BETTER_AUTH_SECRET,
        BETTER_AUTH_URL: BASE_API_ENV.BETTER_AUTH_URL,
        SEED_SUPER_ADMIN_EMAIL: "not-an-email",
      }),
    ).toThrow(/SEED_SUPER_ADMIN_EMAIL/);
  });
});
