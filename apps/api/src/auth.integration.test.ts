import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createAuth } from "@workspace/auth/server";
import { createDb, createDbPool, migrateDatabase } from "@workspace/db";
import { ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./app";
import { createRedisClient } from "./lib/redis";
import { createSessionGovernanceService } from "./modules/sessions/service";

const TEST_BASE_URL = "http://localhost:3000";
const TEST_SECRET = "test_secret_with_at_least_32_characters_for_better_auth";

function applySetCookies(jar: Map<string, string>, setCookies: string[]): void {
  for (const raw of setCookies) {
    const parts = raw.split(";").map((part) => part.trim());
    const [pair, ...attrs] = parts;
    if (!pair) continue;
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = pair.slice(0, eqIndex);
    const value = pair.slice(eqIndex + 1);
    const isExpired = value === "" || attrs.some((attr) => attr.toLowerCase() === "max-age=0");

    if (isExpired) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

function serializeCookieJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function extractCookieHeader(response: Response): string {
  const jar = new Map<string, string>();
  applySetCookies(jar, response.headers.getSetCookie());
  return serializeCookieJar(jar);
}

describe("Spec 02 — AuthN core session flow (Testcontainers PG 17 + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;
  let auth: ReturnType<typeof createAuth>;
  let app: ReturnType<typeof createApp>;
  let deptAliceId: number;
  let deptBobId: number;
  let deptTargetId: number;

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pool = createDbPool(pgContainer.getConnectionUri());
    db = createDb(pool);
    await migrateDatabase(db);

    const insertedRoot = await pool.query<{ id: string }>(
      `INSERT INTO sys_departments (parent_id, name, path, sort_order, status)
       VALUES (NULL, 'Root', '1', 0, 'active')
       RETURNING id`,
    );
    deptAliceId = Number(insertedRoot.rows[0]!.id);

    const insertedChildren = await pool.query<{ id: string }>(
      `INSERT INTO sys_departments (parent_id, name, path, sort_order, status)
       VALUES ($1, 'DeptA', $2, 1, 'active'),
              ($1, 'DeptB', $3, 2, 'active')
       RETURNING id`,
      [deptAliceId, `${deptAliceId}.2`, `${deptAliceId}.3`],
    );
    deptBobId = Number(insertedChildren.rows[0]!.id);
    deptTargetId = Number(insertedChildren.rows[1]!.id);

    redis = createRedisClient(redisContainer.getConnectionUrl());
    auth = createAuth({
      db,
      redis,
      secret: TEST_SECRET,
      baseURL: TEST_BASE_URL,
    });
    app = createApp({
      pool,
      db,
      redis,
      auth,
      captchaPublicConfig: { provider: "none", siteKey: null },
    });

    await auth.api.createUser({
      body: {
        email: "alice@example.com",
        password: "Password123!",
        name: "Alice",
        data: {
          username: "alice",
          deptId: deptAliceId,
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

    const configRes = await app.request("/api/auth-config");
    expect(configRes.status).toBe(200);
    expect(await configRes.json()).toEqual({
      captcha: { provider: "none", siteKey: null },
    });

    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.1",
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
    expect(me.deptId).toBe(deptAliceId);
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

  it("rejects public sign-up and unauthenticated username enumeration attempts", async () => {
    const signUpRes = await app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.2",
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

    const enumRes = await app.request("/api/auth/is-username-available", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.2",
      },
      body: JSON.stringify({ username: "alice" }),
    });
    expect([403, 404]).toContain(enumRes.status);
  });

  it("blocks external direct calls to /api/auth/admin/* (including normalized slash/case variants) with unified 403", async () => {
    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.3",
      },
      body: JSON.stringify({
        username: "alice",
        password: "Password123!",
      }),
    });
    const cookie = extractCookieHeader(signInRes);

    for (const path of [
      "/api/auth/admin/list-users",
      "/api/auth//admin/list-users",
      "/api/auth/ADMIN/list-users",
    ]) {
      const adminRes = await app.request(path, {
        method: "GET",
        headers: { cookie, origin: TEST_BASE_URL },
      });
      expect(adminRes.status).toBe(403);
      expect(errorResponseSchema.parse(await adminRes.json()).code).toBe(ERROR_CODES.FORBIDDEN);
    }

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
        "x-forwarded-for": "203.0.113.4",
      },
      body: JSON.stringify({
        username: "alice",
        password: "Password123!",
      }),
    });
    const cookie = extractCookieHeader(signInRes);

    for (const tamperedDeptId of [999, 0, null]) {
      const updateRes = await app.request("/api/auth/update-user", {
        method: "POST",
        headers: {
          cookie,
          origin: TEST_BASE_URL,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Alice Updated",
          deptId: tamperedDeptId,
        }),
      });
      expect([200, 400]).toContain(updateRes.status);
    }

    const meRes = await app.request("/api/me", {
      headers: { cookie },
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { deptId: number | null };
    expect(me.deptId).toBe(deptAliceId);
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
        "x-forwarded-for": "203.0.113.5",
      },
      body: JSON.stringify({
        username: "bannedcheck",
        password: "Password123!",
      }),
    });
    expect(signInRes.status).toBe(200);
    const cookie = extractCookieHeader(signInRes);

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
    const meErr = errorResponseSchema.parse(await meRes.json());
    expect(meErr.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(meErr.message).toBe("User disabled");
  });

  it("writes Login Logs accurately and blocks cross-field identifier forgery on email sign-in", async () => {
    await pool.query("DELETE FROM sys_login_logs");

    const aliceRow = await pool.query<{ id: string }>('SELECT id FROM "user" WHERE username = $1', [
      "alice",
    ]);
    const aliceId = aliceRow.rows[0]?.id;
    expect(aliceId).toBeDefined();

    // 1. Successful sign-in through loopback reverse proxy
    const okRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.10, 127.0.0.1",
        "user-agent": "TestBrowser/1.0",
      },
      body: JSON.stringify({
        username: "alice",
        password: "Password123!",
      }),
    });
    expect(okRes.status).toBe(200);

    // 2. Wrong password for existing user
    const wrongPwdRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.11",
        "user-agent": "WrongPwdAgent/1.0",
      },
      body: JSON.stringify({
        username: "alice",
        password: "WrongPassword!",
      }),
    });
    expect(wrongPwdRes.status).toBe(401);

    // 3. Unknown username
    const unknownRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-real-ip": "198.51.100.77",
        "user-agent": "ScannerAgent/2.0",
      },
      body: JSON.stringify({
        username: "ghostuser",
        password: "Password123!",
      }),
    });
    expect(unknownRes.status).toBe(401);

    // 4. Banned user attempting login with valid password
    const bannedUser = await auth.api.createUser({
      body: {
        email: "locked@example.com",
        password: "Password123!",
        name: "Locked User",
        data: {
          username: "lockeduser",
        },
      },
    });
    await pool.query('UPDATE "user" SET banned = true, ban_reason = $1 WHERE id = $2', [
      "User suspended",
      bannedUser.user.id,
    ]);

    const bannedRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.12",
        "user-agent": "BannedClient/3.0",
      },
      body: JSON.stringify({
        username: "lockeduser",
        password: "Password123!",
      }),
    });
    expect(bannedRes.status).toBe(403);

    // 5. Email sign-in with forged extra `username` field must log the email, NOT alice
    const forgedEmailRes = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.13",
        "user-agent": "ForgeryAttempt/1.0",
      },
      body: JSON.stringify({
        email: "nobody@example.com",
        username: "alice",
        password: "WrongPassword!",
      }),
    });
    expect(forgedEmailRes.status).toBe(401);

    const logsResult = await pool.query<{
      username: string;
      user_id: string | null;
      status: string;
      fail_reason: string | null;
      ip: string | null;
      user_agent: string | null;
    }>(
      "SELECT username, user_id, status, fail_reason, ip, user_agent FROM sys_login_logs ORDER BY id ASC",
    );

    expect(logsResult.rows).toHaveLength(5);

    expect(logsResult.rows[0]).toMatchObject({
      username: "alice",
      user_id: aliceId,
      status: "success",
      fail_reason: null,
      ip: "203.0.113.10",
      user_agent: "TestBrowser/1.0",
    });

    expect(logsResult.rows[1]).toMatchObject({
      username: "alice",
      user_id: aliceId,
      status: "failure",
      ip: "203.0.113.11",
      user_agent: "WrongPwdAgent/1.0",
    });
    expect(logsResult.rows[1]?.fail_reason).toContain("INVALID_USERNAME_OR_PASSWORD");

    expect(logsResult.rows[2]).toMatchObject({
      username: "ghostuser",
      user_id: null,
      status: "failure",
      ip: "198.51.100.77",
      user_agent: "ScannerAgent/2.0",
    });
    expect(logsResult.rows[2]?.fail_reason).toContain("INVALID_USERNAME_OR_PASSWORD");

    expect(logsResult.rows[3]).toMatchObject({
      username: "lockeduser",
      user_id: bannedUser.user.id,
      status: "failure",
      ip: "203.0.113.12",
      user_agent: "BannedClient/3.0",
    });
    expect(logsResult.rows[3]?.fail_reason).toContain("BANNED_USER");

    expect(logsResult.rows[4]).toMatchObject({
      username: "nobody@example.com",
      user_id: null,
      status: "failure",
      ip: "203.0.113.13",
      user_agent: "ForgeryAttempt/1.0",
    });
    expect(logsResult.rows[4]?.fail_reason).toContain("INVALID_EMAIL_OR_PASSWORD");
  });

  it("enforces Redis-backed per-IP rateLimit and returns 429 without blocking other IPs", async () => {
    const strictAuth = createAuth({
      db,
      redis,
      secret: TEST_SECRET,
      baseURL: TEST_BASE_URL,
      rateLimit: {
        enabled: true,
        signInWindow: 60,
        signInMax: 3,
      },
    });
    const strictApp = createApp({ pool, redis, auth: strictAuth });
    const attackerIp = "203.0.113.99";
    const innocentIp = "203.0.113.100";

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await strictApp.request("/api/auth/sign-in/username", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_BASE_URL,
          "x-forwarded-for": attackerIp,
        },
        body: JSON.stringify({
          username: "alice",
          password: "WrongPassword!",
        }),
      });
      statuses.push(res.status);
    }

    expect(statuses.slice(0, 3)).toEqual([401, 401, 401]);
    expect(statuses[3]).toBe(429);

    // Another IP remains unblocked
    const innocentRes = await strictApp.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": innocentIp,
      },
      body: JSON.stringify({
        username: "alice",
        password: "WrongPassword!",
      }),
    });
    expect(innocentRes.status).toBe(401);
  });

  it("enforces Turnstile CAPTCHA verification (missing/invalid/valid tokens) and fails fast on reserved ALTCHA", async () => {
    expect(() =>
      createAuth({
        db,
        redis,
        secret: TEST_SECRET,
        baseURL: TEST_BASE_URL,
        captcha: { provider: "altcha", hmacKey: "reserved-hmac-key" },
      }),
    ).toThrow(/ALTCHA/);

    const mockTurnstile = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let token: string | null = null;
        try {
          const parsed = JSON.parse(rawBody) as { response?: unknown };
          token = typeof parsed.response === "string" ? parsed.response : null;
        } catch {
          token = new URLSearchParams(rawBody).get("response");
        }
        const ok = token === "valid-turnstile-token";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            ok ? { success: true } : { success: false, "error-codes": ["invalid-input-response"] },
          ),
        );
      });
    });

    await new Promise<void>((resolvePromise) => {
      mockTurnstile.listen(0, "127.0.0.1", () => resolvePromise());
    });

    try {
      const address = mockTurnstile.address() as AddressInfo;
      const verifyUrl = `http://127.0.0.1:${address.port}/siteverify`;

      const captchaAuth = createAuth({
        db,
        redis,
        secret: TEST_SECRET,
        baseURL: TEST_BASE_URL,
        captcha: {
          provider: "cloudflare-turnstile",
          secretKey: "1x0000000000000000000000000000000AA",
          siteVerifyURLOverride: verifyUrl,
        },
      });
      const captchaApp = createApp({
        pool,
        redis,
        auth: captchaAuth,
        captchaPublicConfig: {
          provider: "cloudflare-turnstile",
          siteKey: "1x00000000000000000000AA",
        },
      });

      const cfgRes = await captchaApp.request("/api/auth-config");
      expect(cfgRes.status).toBe(200);
      expect(await cfgRes.json()).toEqual({
        captcha: {
          provider: "cloudflare-turnstile",
          siteKey: "1x00000000000000000000AA",
        },
      });

      // Missing token -> 400
      const missingRes = await captchaApp.request("/api/auth/sign-in/username", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_BASE_URL,
          "x-forwarded-for": "203.0.113.55",
        },
        body: JSON.stringify({ username: "alice", password: "Password123!" }),
      });
      expect(missingRes.status).toBe(400);
      expect(((await missingRes.json()) as { code?: string }).code).toBe("MISSING_RESPONSE");

      // Invalid token -> 403
      const invalidRes = await captchaApp.request("/api/auth/sign-in/username", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_BASE_URL,
          "x-forwarded-for": "203.0.113.56",
          "x-captcha-response": "bad-token",
        },
        body: JSON.stringify({ username: "alice", password: "Password123!" }),
      });
      expect(invalidRes.status).toBe(403);

      // Valid token -> 200
      const validRes = await captchaApp.request("/api/auth/sign-in/username", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_BASE_URL,
          "x-forwarded-for": "203.0.113.57",
          "x-captcha-response": "valid-turnstile-token",
        },
        body: JSON.stringify({ username: "alice", password: "Password123!" }),
      });
      expect(validRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolvePromise) => {
        mockTurnstile.close(() => resolvePromise());
      });
    }
  });

  it("revokes sessions with zero cache delay on banUser and single/all session revocation", async () => {
    const sessionGovernance = createSessionGovernanceService(auth, pool);

    const operator = await auth.api.createUser({
      body: {
        email: "operator@example.com",
        password: "Password123!",
        name: "Operator",
        role: "admin",
        data: { username: "operator" },
      },
    });
    const bob = await auth.api.createUser({
      body: {
        email: "bob@example.com",
        password: "Password123!",
        name: "Bob",
        data: { username: "bob", deptId: deptBobId },
      },
    });

    const opSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.60",
      },
      body: JSON.stringify({ username: "operator", password: "Password123!" }),
    });
    expect(opSignIn.status).toBe(200);
    const opHeaders = new Headers({ cookie: extractCookieHeader(opSignIn) });

    const bobSignIn1 = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.61",
      },
      body: JSON.stringify({ username: "bob", password: "Password123!" }),
    });
    const bobSignIn2 = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.62",
      },
      body: JSON.stringify({ username: "bob", password: "Password123!" }),
    });
    expect(bobSignIn1.status).toBe(200);
    expect(bobSignIn2.status).toBe(200);
    const bobCookie1 = extractCookieHeader(bobSignIn1);
    const bobCookie2 = extractCookieHeader(bobSignIn2);

    const bobMe1 = await app.request("/api/me", { headers: { cookie: bobCookie1 } });
    const bobMe2 = await app.request("/api/me", { headers: { cookie: bobCookie2 } });
    expect(bobMe1.status).toBe(200);
    expect(bobMe2.status).toBe(200);
    const bobMe1Body = (await bobMe1.json()) as { sessionId: string };

    const bobSessions = await sessionGovernance.listUserSessions({
      headers: opHeaders,
      userId: bob.user.id,
    });
    expect(bobSessions.length).toBeGreaterThanOrEqual(2);

    const session1 = bobSessions.find((s) => s.id === bobMe1Body.sessionId);
    expect(session1).toBeDefined();

    // Revoke only session1 -> cookie1 fails immediately, cookie2 stays active
    await sessionGovernance.revokeUserSession({
      headers: opHeaders,
      sessionToken: session1!.token,
    });

    const afterRevoke1 = await app.request("/api/me", { headers: { cookie: bobCookie1 } });
    const stillActive2 = await app.request("/api/me", { headers: { cookie: bobCookie2 } });
    expect(afterRevoke1.status).toBe(401);
    expect(stillActive2.status).toBe(200);

    // Ban Bob -> remaining cookie2 immediately fails on very next request (zero cache window)
    await sessionGovernance.banUser({
      headers: opHeaders,
      userId: bob.user.id,
      banReason: "User disabled by operator",
    });

    const afterBan2 = await app.request("/api/me", { headers: { cookie: bobCookie2 } });
    expect([401, 403]).toContain(afterBan2.status);

    // Banned user cannot sign in again
    const blockedSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.63",
      },
      body: JSON.stringify({ username: "bob", password: "Password123!" }),
    });
    expect(blockedSignIn.status).toBe(403);

    // Unban restores login ability and revokeUserSessions works cleanly
    await sessionGovernance.unbanUser({
      headers: opHeaders,
      userId: bob.user.id,
    });
    const unbannedSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.64",
      },
      body: JSON.stringify({ username: "bob", password: "Password123!" }),
    });
    expect(unbannedSignIn.status).toBe(200);
    const freshCookie = extractCookieHeader(unbannedSignIn);
    expect((await app.request("/api/me", { headers: { cookie: freshCookie } })).status).toBe(200);

    await sessionGovernance.revokeUserSessions({
      headers: opHeaders,
      userId: bob.user.id,
    });
    expect((await app.request("/api/me", { headers: { cookie: freshCookie } })).status).toBe(401);
    expect(operator.user.id).toBeTruthy();
  });

  it("propagates impersonatedBy, handles target ban escape, and immediately kills impersonation if operator is banned", async () => {
    const sessionGovernance = createSessionGovernanceService(auth, pool);

    const superAdmin = await auth.api.createUser({
      body: {
        email: "superop@example.com",
        password: "Password123!",
        name: "Super Operator",
        role: "admin",
        data: { username: "superop", deptId: deptAliceId },
      },
    });
    const delegateOp = await auth.api.createUser({
      body: {
        email: "delegateop@example.com",
        password: "Password123!",
        name: "Delegate Operator",
        role: "admin",
        data: { username: "delegateop", deptId: deptBobId },
      },
    });
    const targetUser = await auth.api.createUser({
      body: {
        email: "targetuser@example.com",
        password: "Password123!",
        name: "Target User",
        data: { username: "targetuser", deptId: deptTargetId },
      },
    });

    const jar = new Map<string, string>();
    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.70",
      },
      body: JSON.stringify({ username: "superop", password: "Password123!" }),
    });
    expect(signInRes.status).toBe(200);
    applySetCookies(jar, signInRes.headers.getSetCookie());

    // Calling stop-impersonating while NOT impersonating returns 400
    const notImpersonatingRes = await app.request("/api/sessions/stop-impersonating", {
      method: "POST",
      headers: { cookie: serializeCookieJar(jar) },
    });
    expect(notImpersonatingRes.status).toBe(400);
    expect(errorResponseSchema.parse(await notImpersonatingRes.json()).code).toBe(
      ERROR_CODES.VALIDATION_ERROR,
    );

    const loginLogsBefore = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_login_logs",
    );

    // Start impersonation through server-side governance service
    const imp = await sessionGovernance.impersonateUser({
      headers: new Headers({ cookie: serializeCookieJar(jar) }),
      userId: targetUser.user.id,
    });
    applySetCookies(jar, imp.setCookies);
    const impersonatedCookieHeader = serializeCookieJar(jar);

    // Impersonation must NOT pollute sys_login_logs
    const loginLogsAfter = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_login_logs",
    );
    expect(loginLogsAfter.rows[0]?.count).toBe(loginLogsBefore.rows[0]?.count);

    // /api/me shows target user identity + operator impersonatedBy trace
    const impMeRes = await app.request("/api/me", {
      headers: { cookie: impersonatedCookieHeader },
    });
    expect(impMeRes.status).toBe(200);
    const impMe = (await impMeRes.json()) as {
      userId: string;
      username: string | null;
      deptId: number | null;
      impersonatedBy: string | null;
    };
    expect(impMe.userId).toBe(targetUser.user.id);
    expect(impMe.username).toBe("targetuser");
    expect(impMe.deptId).toBe(deptTargetId);
    expect(impMe.impersonatedBy).toBe(superAdmin.user.id);

    // Even if target user becomes banned mid-impersonation, operator can still stop impersonating
    await pool.query('UPDATE "user" SET banned = true WHERE id = $1', [targetUser.user.id]);
    const stopRes = await app.request("/api/sessions/stop-impersonating", {
      method: "POST",
      headers: { cookie: impersonatedCookieHeader },
    });
    expect(stopRes.status).toBe(200);
    const stopBody = (await stopRes.json()) as {
      userId: string;
      username: string | null;
      impersonatedBy: string | null;
    };
    expect(stopBody.userId).toBe(superAdmin.user.id);
    expect(stopBody.username).toBe("superop");
    expect(stopBody.impersonatedBy).toBeNull();
    applySetCookies(jar, stopRes.headers.getSetCookie());

    // Restored cookies resolve back to original operator with impersonatedBy === null
    const restoredMeRes = await app.request("/api/me", {
      headers: { cookie: serializeCookieJar(jar) },
    });
    expect(restoredMeRes.status).toBe(200);
    expect(((await restoredMeRes.json()) as { userId: string }).userId).toBe(superAdmin.user.id);

    // Old impersonation session token is immediately invalid
    expect(
      (await app.request("/api/me", { headers: { cookie: impersonatedCookieHeader } })).status,
    ).toBe(401);

    // Unban targetUser, then test B2: banning an operator immediately kills their active Impersonation session
    await pool.query('UPDATE "user" SET banned = false WHERE id = $1', [targetUser.user.id]);

    const delegateJar = new Map<string, string>();
    const delSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "203.0.113.71",
      },
      body: JSON.stringify({ username: "delegateop", password: "Password123!" }),
    });
    expect(delSignIn.status).toBe(200);
    applySetCookies(delegateJar, delSignIn.headers.getSetCookie());

    const delImp = await sessionGovernance.impersonateUser({
      headers: new Headers({ cookie: serializeCookieJar(delegateJar) }),
      userId: targetUser.user.id,
    });
    applySetCookies(delegateJar, delImp.setCookies);
    const delImpCookie = serializeCookieJar(delegateJar);
    expect((await app.request("/api/me", { headers: { cookie: delImpCookie } })).status).toBe(200);

    // Super Admin bans delegateOp -> delegateOp's active impersonation session dies immediately
    await sessionGovernance.banUser({
      headers: new Headers({ cookie: serializeCookieJar(jar) }),
      userId: delegateOp.user.id,
      banReason: "Compromised operator",
    });

    const afterOpBanMe = await app.request("/api/me", {
      headers: { cookie: delImpCookie },
    });
    expect([401, 403]).toContain(afterOpBanMe.status);
  });
});
