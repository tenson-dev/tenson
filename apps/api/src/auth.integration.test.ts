import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { createAuth } from "@workspace/auth/server";
import { ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./app";
import { createSessionGovernanceService } from "./modules/sessions/service";
import {
  type ApiTestHarness,
  createApiTestHarness,
  extractCookieHeader,
  TEST_BASE_URL,
  TEST_SECRET,
} from "./test-utils/harness";

describe("Spec 02 — AuthN core session flow (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let deptAliceId: number;
  let deptBobId: number;
  let deptTargetId: number;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      captchaPublicConfig: { provider: "none", siteKey: null },
    });

    const insertedRoot = await harness.pool.query<{ id: string }>(
      `INSERT INTO sys_departments (parent_id, name, path, sort_order, status)
       VALUES (NULL, 'Root', '1', 0, 'active')
       RETURNING id`,
    );
    deptAliceId = Number(insertedRoot.rows[0]!.id);

    const insertedChildren = await harness.pool.query<{ id: string }>(
      `INSERT INTO sys_departments (parent_id, name, path, sort_order, status)
       VALUES ($1, 'DeptA', $2, 1, 'active'),
              ($1, 'DeptB', $3, 2, 'active')
       RETURNING id`,
      [deptAliceId, `${deptAliceId}.2`, `${deptAliceId}.3`],
    );
    deptBobId = Number(insertedChildren.rows[0]!.id);
    deptTargetId = Number(insertedChildren.rows[1]!.id);

    await harness.auth.api.createUser({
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
    await harness?.dispose();
  });

  it("signs in by username, stores session in Redis, accesses /api/me, and revokes on sign-out", async () => {
    const { app, redis } = harness;
    const anonRes = await app.request("/api/me");
    expect(anonRes.status).toBe(401);
    expect(errorResponseSchema.parse(await anonRes.json()).code).toBe(ERROR_CODES.UNAUTHORIZED);

    const configRes = await app.request("/api/auth-config");
    expect(configRes.status).toBe(200);
    expect(await configRes.json()).toEqual({
      captcha: { provider: "none", siteKey: null },
    });

    const alice = await harness.signIn("alice", "Password123!", { ip: "203.0.113.1" });
    expect(alice.cookie).toContain("better-auth.session_token=");

    // Confirm Redis secondaryStorage holds the active session key
    const redisKeys = await redis.keys("ba:*");
    expect(redisKeys.length).toBeGreaterThan(0);

    const meRes = await alice.request("/api/me");
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      username: string | null;
      deptId: number | null;
      impersonatedBy: string | null;
    };
    expect(me.username).toBe("alice");
    expect(me.deptId).toBe(deptAliceId);
    expect(me.impersonatedBy).toBeNull();

    const signOutRes = await alice.request("/api/auth/sign-out", {
      method: "POST",
      headers: { origin: TEST_BASE_URL },
    });
    expect(signOutRes.status).toBe(200);

    const afterSignOutRes = await alice.request("/api/me");
    expect(afterSignOutRes.status).toBe(401);
  });

  it("rejects public sign-up and unauthenticated username enumeration attempts", async () => {
    const { app } = harness;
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
    const alice = await harness.signIn("alice", "Password123!", { ip: "203.0.113.3" });

    for (const path of [
      "/api/auth/admin/list-users",
      "/api/auth//admin/list-users",
      "/api/auth/ADMIN/list-users",
    ]) {
      const adminRes = await alice.request(path, {
        method: "GET",
        headers: { origin: TEST_BASE_URL },
      });
      expect(adminRes.status).toBe(403);
      expect(errorResponseSchema.parse(await adminRes.json()).code).toBe(ERROR_CODES.FORBIDDEN);
    }

    const banRes = await alice.json(
      "/api/auth/admin/ban-user",
      "POST",
      { userId: "any" },
      { origin: TEST_BASE_URL },
    );
    expect(banRes.status).toBe(403);
  });

  it("prevents clients from tampering with input:false deptId via update-user", async () => {
    const alice = await harness.signIn("alice", "Password123!", { ip: "203.0.113.4" });

    for (const tamperedDeptId of [999, 0, null]) {
      const updateRes = await alice.json(
        "/api/auth/update-user",
        "POST",
        {
          name: "Alice Updated",
          deptId: tamperedDeptId,
        },
        { origin: TEST_BASE_URL },
      );
      expect([200, 400]).toContain(updateRes.status);
    }

    const meRes = await alice.request("/api/me");
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { deptId: number | null };
    expect(me.deptId).toBe(deptAliceId);
  });

  it("returns 403 from authMiddleware when the authenticated user has banned=true", async () => {
    const { auth, pool, redis } = harness;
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

    const bannedSession = await harness.signIn("bannedcheck", "Password123!", {
      ip: "203.0.113.5",
    });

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

    const meRes = await bannedSession.request("/api/me");
    expect(meRes.status).toBe(403);
    const meErr = errorResponseSchema.parse(await meRes.json());
    expect(meErr.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(meErr.message).toBe("User disabled");
  });

  it("writes Login Logs accurately and blocks cross-field identifier forgery on email sign-in", async () => {
    const { app, auth, pool } = harness;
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
    const { db, pool, redis } = harness;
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
    const { db, pool, redis } = harness;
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
    const { app, auth, db, eventHub } = harness;
    const sessionGovernance = createSessionGovernanceService(auth, db, eventHub);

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

    const opSession = await harness.signIn("operator", "Password123!", { ip: "203.0.113.60" });
    const opHeaders = opSession.headers;

    const bobSession1 = await harness.signIn("bob", "Password123!", { ip: "203.0.113.61" });
    const bobSession2 = await harness.signIn("bob", "Password123!", { ip: "203.0.113.62" });

    const bobMe1 = await bobSession1.request("/api/me");
    const bobMe2 = await bobSession2.request("/api/me");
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

    const afterRevoke1 = await bobSession1.request("/api/me");
    const stillActive2 = await bobSession2.request("/api/me");
    expect(afterRevoke1.status).toBe(401);
    expect(stillActive2.status).toBe(200);

    // Ban Bob -> remaining cookie2 immediately fails on very next request (zero cache window)
    await sessionGovernance.banUser({
      headers: opHeaders,
      userId: bob.user.id,
      banReason: "User disabled by operator",
    });

    const afterBan2 = await bobSession2.request("/api/me");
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
    const { app, auth, db, eventHub, pool } = harness;
    const sessionGovernance = createSessionGovernanceService(auth, db, eventHub);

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

    const superSession = await harness.signIn("superop", "Password123!", { ip: "203.0.113.70" });

    // Calling stop-impersonating while NOT impersonating returns 400
    const notImpersonatingRes = await superSession.request("/api/sessions/stop-impersonating", {
      method: "POST",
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
      headers: superSession.headers,
      userId: targetUser.user.id,
    });
    superSession.applySetCookies(imp.setCookies);
    const impersonatedCookieHeader = superSession.cookie;

    // Impersonation must NOT pollute sys_login_logs
    const loginLogsAfter = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_login_logs",
    );
    expect(loginLogsAfter.rows[0]?.count).toBe(loginLogsBefore.rows[0]?.count);

    // /api/me shows target user identity + operator impersonatedBy trace
    const impMeRes = await superSession.request("/api/me");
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
    const stopRes = await superSession.request("/api/sessions/stop-impersonating", {
      method: "POST",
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
    superSession.applyResponse(stopRes);

    // Restored cookies resolve back to original operator with impersonatedBy === null
    const restoredMeRes = await superSession.request("/api/me");
    expect(restoredMeRes.status).toBe(200);
    expect(((await restoredMeRes.json()) as { userId: string }).userId).toBe(superAdmin.user.id);

    // Old impersonation session token is immediately invalid
    expect(
      (await app.request("/api/me", { headers: { cookie: impersonatedCookieHeader } })).status,
    ).toBe(401);

    // Unban targetUser, then test B2: banning an operator immediately kills their active Impersonation session
    await pool.query('UPDATE "user" SET banned = false WHERE id = $1', [targetUser.user.id]);

    const delegateSession = await harness.signIn("delegateop", "Password123!", {
      ip: "203.0.113.71",
    });
    const delImp = await sessionGovernance.impersonateUser({
      headers: delegateSession.headers,
      userId: targetUser.user.id,
    });
    delegateSession.applySetCookies(delImp.setCookies);
    expect((await delegateSession.request("/api/me")).status).toBe(200);

    // Super Admin bans delegateOp -> delegateOp's active impersonation session dies immediately
    await sessionGovernance.banUser({
      headers: superSession.headers,
      userId: delegateOp.user.id,
      banReason: "Compromised operator",
    });

    const afterOpBanMe = await delegateSession.request("/api/me");
    expect([401, 403]).toContain(afterOpBanMe.status);
  });
});
