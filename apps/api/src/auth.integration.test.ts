import { ERROR_CODES, errorResponseSchema } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSessionGovernanceService } from "./modules/sessions/service";
import {
  type ApiTestHarness,
  createApiTestHarness,
  extractCookieHeader,
  TEST_BASE_URL,
} from "./test-utils/harness";

describe("Session governance and Auth HTTP boundary (Testcontainers PG 17 + Redis 7)", () => {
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

  it("exposes the CAPTCHA config and reads User and Session details through /api/me", async () => {
    const { app } = harness;
    const anonRes = await app.request("/api/me");
    expect(anonRes.status).toBe(401);
    expect(errorResponseSchema.parse(await anonRes.json()).code).toBe(ERROR_CODES.UNAUTHORIZED);

    const configRes = await app.request("/api/auth-config");
    expect(configRes.status).toBe(200);
    expect(await configRes.json()).toEqual({ captcha: { provider: "none", siteKey: null } });

    const alice = await harness.signIn("alice", "Password123!");
    const meRes = await alice.request("/api/me");
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({
      username: "alice",
      deptId: deptAliceId,
      impersonatedBy: null,
    });
  });

  it("returns the Hono 404 response for Better Auth native routes even with an active Session", async () => {
    const alice = await harness.signIn("alice", "Password123!");
    const nativeRoutes = [
      ["GET", "/api/auth/admin"],
      ["GET", "/api/auth/admin/"],
      ["GET", "/api/auth/admin/list-users"],
      ["GET", "/api/auth/admin/list-users/"],
      ["GET", "/api/auth//admin/list-users"],
      ["GET", "/api/auth/admin//list-users"],
      ["GET", "/api/auth/ADMIN/list-users"],
      ["POST", "/api/auth/admin/ban-user"],
      ["POST", "/api/auth/sign-in/username"],
      ["POST", "/api/auth/sign-in/email"],
      ["POST", "/api/auth/sign-up/email"],
      ["POST", "/api/auth/update-user"],
      ["POST", "/api/auth/change-password"],
      ["GET", "/api/auth/list-sessions"],
      ["POST", "/api/auth/revoke-session"],
      ["GET", "/api/auth/get-session"],
      ["POST", "/api/auth/is-username-available"],
    ] as const;

    for (const [method, path] of nativeRoutes) {
      const response = await alice.request(path, { method, headers: { origin: TEST_BASE_URL } });
      expect(response.status, method + " " + path).toBe(404);
      expect(errorResponseSchema.parse(await response.json())).toMatchObject({
        code: ERROR_CODES.NOT_FOUND,
        requestId: response.headers.get("x-request-id"),
      });
    }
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

  it("revokes sessions with zero cache delay on banUser and single/all session revocation", async () => {
    const { app, auth, db, redis, eventHub } = harness;
    const sessionGovernance = createSessionGovernanceService(auth, db, redis, eventHub);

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

    const bobSessions = await sessionGovernance.listActiveSessionSummariesByUser(bob.user.id);
    expect(bobSessions.length).toBeGreaterThanOrEqual(2);

    const session1 = bobSessions.find((s) => s.id === bobMe1Body.sessionId);
    expect(session1).toBeDefined();

    // Revoke only session1 -> cookie1 fails immediately, cookie2 stays active
    await sessionGovernance.revokeActiveSessionById({
      headers: opHeaders,
      sessionId: session1!.id,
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
    const blockedSignIn = await app.request("/api/auth/sign-in", {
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
    const unbannedSignIn = await app.request("/api/auth/sign-in", {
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
    const { app, auth, db, eventHub, pool, redis } = harness;
    const sessionGovernance = createSessionGovernanceService(auth, db, redis, eventHub);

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
