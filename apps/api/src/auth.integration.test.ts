import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createAuth } from "@workspace/auth/server";
import { createDb, createDbPool, migrateDatabase } from "@workspace/db";
import { ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./app";
import { createRedisClient } from "./lib/redis";

const TEST_BASE_URL = "http://localhost:3000";
const TEST_SECRET = "test_secret_with_at_least_32_characters_for_better_auth";

function extractCookieHeader(response: Response): string {
  const setCookies = response.headers.getSetCookie();
  return setCookies.map((cookie) => cookie.split(";")[0]).join("; ");
}

describe("Spec 02 — AuthN core session flow (Testcontainers PG 17 + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;
  let auth: ReturnType<typeof createAuth>;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pool = createDbPool(pgContainer.getConnectionUri());
    db = createDb(pool);
    await migrateDatabase(db);

    redis = createRedisClient(redisContainer.getConnectionUrl());
    auth = createAuth({
      db,
      redis,
      secret: TEST_SECRET,
      baseURL: TEST_BASE_URL,
    });
    app = createApp({ pool, redis, auth });

    await auth.api.createUser({
      body: {
        email: "alice@example.com",
        password: "Password123!",
        name: "Alice",
        data: {
          username: "alice",
          deptId: 10,
        },
      },
    });
  });

  afterAll(async () => {
    await Promise.allSettled([
      redis?.quit(),
      pool?.end(),
      pgContainer?.stop(),
      redisContainer?.stop(),
    ]);
  });

  it("signs in by username, stores session in Redis, accesses /api/me, and revokes on sign-out", async () => {
    const anonRes = await app.request("/api/me");
    expect(anonRes.status).toBe(401);
    expect(errorResponseSchema.parse(await anonRes.json()).code).toBe(ERROR_CODES.UNAUTHORIZED);

    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({
        username: "alice",
        password: "Password123!",
      }),
    });
    expect(signInRes.status).toBe(200);
    const cookie = extractCookieHeader(signInRes);
    expect(cookie).toContain("better-auth.session_token=");

    // Confirm Redis secondaryStorage holds the active session key
    const redisKeys = await redis.keys("ba:*");
    expect(redisKeys.length).toBeGreaterThan(0);

    const meRes = await app.request("/api/me", {
      headers: { cookie },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      username: string | null;
      deptId: number | null;
      impersonatedBy: string | null;
    };
    expect(me.username).toBe("alice");
    expect(me.deptId).toBe(10);
    expect(me.impersonatedBy).toBeNull();

    const signOutRes = await app.request("/api/auth/sign-out", {
      method: "POST",
      headers: {
        cookie,
        origin: TEST_BASE_URL,
      },
    });
    expect(signOutRes.status).toBe(200);

    const afterSignOutRes = await app.request("/api/me", {
      headers: { cookie },
    });
    expect(afterSignOutRes.status).toBe(401);
  });

  it("rejects public sign-up attempts", async () => {
    const signUpRes = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({
        email: "intruder@example.com",
        password: "Password123!",
        name: "Intruder",
        username: "intruder",
      }),
    });
    expect(signUpRes.status).toBeGreaterThanOrEqual(400);
    expect(signUpRes.status).toBeLessThan(500);
  });

  it("blocks external direct calls to /api/auth/admin/* with 403", async () => {
    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({
        username: "alice",
        password: "Password123!",
      }),
    });
    const cookie = extractCookieHeader(signInRes);

    const adminRes = await app.request("/api/auth/admin/list-users", {
      method: "GET",
      headers: { cookie, origin: TEST_BASE_URL },
    });
    expect(adminRes.status).toBe(403);
    expect(errorResponseSchema.parse(await adminRes.json()).code).toBe(ERROR_CODES.FORBIDDEN);

    const banRes = await app.request("/api/auth/admin/ban-user", {
      method: "POST",
      headers: {
        cookie,
        origin: TEST_BASE_URL,
        "content-type": "application/json",
      },
      body: JSON.stringify({ userId: "any" }),
    });
    expect(banRes.status).toBe(403);
  });

  it("prevents clients from tampering with input:false deptId via update-user", async () => {
    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({
        username: "alice",
        password: "Password123!",
      }),
    });
    const cookie = extractCookieHeader(signInRes);

    const updateRes = await app.request("/api/auth/update-user", {
      method: "POST",
      headers: {
        cookie,
        origin: TEST_BASE_URL,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Alice Updated",
        deptId: 999,
      }),
    });
    // Better Auth either rejects disallowed input:false fields (400) or ignores them; either way deptId must stay 10.
    expect([200, 400]).toContain(updateRes.status);

    const meRes = await app.request("/api/me", {
      headers: { cookie },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { deptId: number | null };
    expect(me.deptId).toBe(10);
  });

  it("returns 403 from authMiddleware when the authenticated user has banned=true", async () => {
    const created = await auth.api.createUser({
      body: {
        email: "banned-check@example.com",
        password: "Password123!",
        name: "Banned Check",
        data: {
          username: "bannedcheck",
        },
      },
    });

    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
      },
      body: JSON.stringify({
        username: "bannedcheck",
        password: "Password123!",
      }),
    });
    expect(signInRes.status).toBe(200);
    const cookie = extractCookieHeader(signInRes);

    // Simulate a session payload whose user is marked banned (e.g., before session purge).
    await pool.query('UPDATE "user" SET banned = true, ban_reason = $1 WHERE id = $2', [
      "Policy violation",
      created.user.id,
    ]);

    const keys = await redis.keys("ba:*");
    for (const key of keys) {
      const raw = await redis.get(key);
      if (raw && raw.includes(created.user.id)) {
        const parsed = JSON.parse(raw) as { user?: { banned?: boolean } };
        if (parsed.user) {
          parsed.user.banned = true;
          await redis.set(key, JSON.stringify(parsed), "KEEPTTL");
        }
      }
    }

    const meRes = await app.request("/api/me", {
      headers: { cookie },
    });
    expect(meRes.status).toBe(403);
    expect(errorResponseSchema.parse(await meRes.json()).code).toBe(ERROR_CODES.FORBIDDEN);
  });
});
