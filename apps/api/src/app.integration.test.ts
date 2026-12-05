import { createRoute, z } from "@hono/zod-openapi";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import type { AuthInstance } from "@workspace/auth/server";
import { createDbPool } from "@workspace/db";
import { ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./app";
import { parseEnv } from "./env";
import { createRedisClient } from "./lib/redis";

describe("apps/api environment validation", () => {
  it("parses valid environment configuration with defaults", () => {
    const env = parseEnv({
      DATABASE_URL: "postgresql://admin:pass@localhost:5432/tanstack_admin",
      REDIS_URL: "redis://:pass@localhost:6379/0",
      BETTER_AUTH_SECRET: "a".repeat(32),
      BETTER_AUTH_URL: "http://localhost:3000",
      FIELD_ENCRYPTION_KEY: "0".repeat(64),
      S3_ENDPOINT: "http://localhost:9000",
      S3_REGION: "us-east-1",
      S3_BUCKET: "tanstack-admin-uploads",
      S3_ACCESS_KEY: "rustfsadmin",
      S3_SECRET_KEY: "rustfsadmin_dev_password",
    });

    expect(env.API_PORT).toBe(3001);
    expect(env.NODE_ENV).toBe("development");
    expect(env.S3_FORCE_PATH_STYLE).toBe(true);
  });

  it("throws a diagnostic error when required variables are missing or malformed", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
    expect(() =>
      parseEnv({
        DATABASE_URL: "not-a-url",
        REDIS_URL: "redis://localhost:6379/0",
        BETTER_AUTH_SECRET: "short",
        BETTER_AUTH_URL: "http://localhost:3000",
        FIELD_ENCRYPTION_KEY: "bad-hex",
        S3_ENDPOINT: "http://localhost:9000",
        S3_REGION: "us-east-1",
        S3_BUCKET: "uploads",
        S3_ACCESS_KEY: "key",
        S3_SECRET_KEY: "secret",
      }),
    ).toThrow(/BETTER_AUTH_SECRET|FIELD_ENCRYPTION_KEY/);
  });

  it("rejects malformed TRUSTED_PROXIES, unconfigured production Turnstile, and reserved altcha", () => {
    const validBase = {
      DATABASE_URL: "postgresql://admin:pass@localhost:5432/tanstack_admin",
      REDIS_URL: "redis://:pass@localhost:6379/0",
      BETTER_AUTH_SECRET: "a".repeat(32),
      BETTER_AUTH_URL: "http://localhost:3000",
      FIELD_ENCRYPTION_KEY: "0".repeat(64),
      S3_ENDPOINT: "http://localhost:9000",
      S3_REGION: "us-east-1",
      S3_BUCKET: "tanstack-admin-uploads",
      S3_ACCESS_KEY: "rustfsadmin",
      S3_SECRET_KEY: "rustfsadmin_dev_password",
    };

    expect(() => parseEnv({ ...validBase, TRUSTED_PROXIES: "127.0.0.1/33,not-a-cidr" })).toThrow(
      /TRUSTED_PROXIES/,
    );
    expect(() => parseEnv({ ...validBase, CAPTCHA_PROVIDER: "altcha" })).toThrow(
      /CAPTCHA_PROVIDER/,
    );
    expect(() =>
      parseEnv({ ...validBase, NODE_ENV: "production", CAPTCHA_PROVIDER: "turnstile" }),
    ).toThrow(/TURNSTILE_SECRET_KEY/);
    expect(
      parseEnv({ ...validBase, NODE_ENV: "production", CAPTCHA_PROVIDER: "none" }).CAPTCHA_PROVIDER,
    ).toBe("none");
  });
});

describe("apps/api HTTP seam integration (Testcontainers PG 17 + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let redis: ReturnType<typeof createRedisClient>;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pool = createDbPool(pgContainer.getConnectionUri());
    redis = createRedisClient(redisContainer.getConnectionUrl());
    app = createApp({ pool, redis, auth: {} as AuthInstance });
  });

  afterAll(async () => {
    await Promise.allSettled([
      redis?.quit(),
      pool?.end(),
      pgContainer?.stop(),
      redisContainer?.stop(),
    ]);
  });

  it("returns 200 healthy from /api/health with real DB and Redis checks", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBeTruthy();

    const body = (await res.json()) as {
      status: string;
      checks: { database: { ok: boolean }; redis: { ok: boolean } };
    };
    expect(body.status).toBe("ok");
    expect(body.checks.database.ok).toBe(true);
    expect(body.checks.redis.ok).toBe(true);
  });

  it("returns 503 degraded when database check fails", async () => {
    const brokenPool = createDbPool("postgresql://bad:bad@127.0.0.1:1/bad", {
      connectionTimeoutMillis: 1000,
    });
    try {
      const degradedApp = createApp({ pool: brokenPool, redis, auth: {} as AuthInstance });
      const res = await degradedApp.request("/api/health");
      expect(res.status).toBe(503);
      const body = (await res.json()) as {
        status: string;
        checks: { database: { ok: boolean }; redis: { ok: boolean } };
      };
      expect(body.status).toBe("degraded");
      expect(body.checks.database.ok).toBe(false);
      expect(body.checks.redis.ok).toBe(true);
    } finally {
      await brokenPool.end();
    }
  });

  it("returns unified error JSON for 404 routes and unhandled 500 errors", async () => {
    const notFoundRes = await app.request("/api/does-not-exist");
    expect(notFoundRes.status).toBe(404);
    const notFoundBody = errorResponseSchema.parse(await notFoundRes.json());
    expect(notFoundBody.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(notFoundBody.requestId).toBeTruthy();

    const failingApp = createApp({ pool, redis, auth: {} as AuthInstance });
    failingApp.get("/api/test-boom", () => {
      throw new Error("unexpected boom");
    });

    const validatedRoute = createRoute({
      method: "get",
      path: "/api/test-validated",
      request: {
        query: z.object({
          page: z.coerce.number().int().min(1),
        }),
      },
      responses: {
        200: {
          description: "ok",
          content: {
            "application/json": {
              schema: z.object({ ok: z.boolean() }),
            },
          },
        },
      },
    });
    failingApp.openapi(validatedRoute, (c) => c.json({ ok: true }, 200));

    const errorRes = await failingApp.request("/api/test-boom");
    expect(errorRes.status).toBe(500);
    const errorBody = errorResponseSchema.parse(await errorRes.json());
    expect(errorBody.code).toBe(ERROR_CODES.INTERNAL_ERROR);
    expect(errorBody.requestId).toBeTruthy();

    const invalidRes = await failingApp.request("/api/test-validated?page=0");
    expect(invalidRes.status).toBe(400);
    const invalidBody = errorResponseSchema.parse(await invalidRes.json());
    expect(invalidBody.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(invalidBody.requestId).toBeTruthy();
    expect(invalidBody.details).toBeTruthy();
  });

  it("exposes OpenAPI 3.1 JSON at /doc and Scalar API docs HTML at /reference", async () => {
    const docRes = await app.request("/doc");
    expect(docRes.status).toBe(200);
    const doc = (await docRes.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(doc.openapi).toMatch(/^3\.1\./);
    expect(doc.paths["/api/health"]).toBeDefined();

    const refRes = await app.request("/reference");
    expect(refRes.status).toBe(200);
    const html = await refRes.text();
    expect(html.toLowerCase()).toContain("scalar");
  });
});
