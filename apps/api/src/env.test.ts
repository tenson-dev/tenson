import { describe, expect, it } from "vitest";

import { parseEnv } from "./env";

const BASE_ENV = {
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

describe("Spec 05-01 — API startup environment encryption key validation", () => {
  it("parses valid encryption key version, legacy keys, and optional blind index key", () => {
    const parsed = parseEnv({
      ...BASE_ENV,
      FIELD_ENCRYPTION_KEY_VERSION: "v2",
      FIELD_ENCRYPTION_LEGACY_KEYS:
        "v1:2222222222222222222222222222222222222222222222222222222222222222",
      BLIND_INDEX_KEY: "3333333333333333333333333333333333333333333333333333333333333333",
    });

    expect(parsed.FIELD_ENCRYPTION_KEY_VERSION).toBe("v2");
    expect(parsed.BLIND_INDEX_KEY).toHaveLength(64);
  });

  it("rejects example placeholder encryption key in production and malformed legacy keys", () => {
    expect(() =>
      parseEnv({
        ...BASE_ENV,
        NODE_ENV: "production",
        CAPTCHA_PROVIDER: "none",
        FIELD_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      }),
    ).toThrow(/placeholder/i);

    expect(() =>
      parseEnv({
        ...BASE_ENV,
        FIELD_ENCRYPTION_LEGACY_KEYS: "bad-format",
      }),
    ).toThrow(/FIELD_ENCRYPTION_LEGACY_KEYS/);
  });
});
