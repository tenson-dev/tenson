import {
  DATA_SCOPES,
  ERROR_CODES,
  errorResponseSchema,
  PERMISSIONS,
  REALTIME_EVENT_TYPES,
} from "@tenson/shared";
import { passwordExpiryDaysSetting } from "@tenson/shared/settings";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { currentSessionResponseSchema } from "../../../src/modules/sessions/schema";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  TEST_BASE_URL,
} from "../../support/harness";

describe("Session governance and Auth HTTP boundary (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let deptAliceId: number;
  let deptBobId: number;
  let deptTargetId: number;
  let operatorRoleId: number;
  let admin: TestSession;
  const delayedReadStarted = Promise.withResolvers<void>();
  const releaseDelayedRead = Promise.withResolvers<void>();

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      captchaPublicConfig: { provider: "none", siteKey: null },
    });

    const { app, protect } = harness;
    app.use("/api/test/session-renewal", ...protect());
    app.get("/api/test/session-renewal", async (c) => {
      delayedReadStarted.resolve();
      await releaseDelayedRead.promise;
      return c.json({ ok: true });
    });

    deptAliceId = harness.seeded!.rootDepartment.id;
    const insertedChildren = await harness.pool.query<{ id: string }>(
      `INSERT INTO sys_departments (parent_id, name, path, sort_order, status)
       VALUES ($1, 'DeptA', $2, 1, 'active'),
              ($1, 'DeptB', $3, 2, 'active')
       RETURNING id`,
      [deptAliceId, `${deptAliceId}.2`, `${deptAliceId}.3`],
    );
    deptBobId = Number(insertedChildren.rows[0]!.id);
    deptTargetId = Number(insertedChildren.rows[1]!.id);

    await harness.createUser({
      email: "alice@example.com",
      password: "Password123!",
      name: "Alice",
      username: "alice",
      deptId: deptAliceId,
    });

    admin = await harness.signIn("admin", "Admin123!");
    const role = await admin.json("/api/roles", "POST", {
      name: "Impersonation operator",
      code: "test_impersonator",
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [PERMISSIONS.SYSTEM_USER_IMPERSONATE],
    });
    expect(role.status).toBe(201);
    ({ id: operatorRoleId } = (await role.json()) as { id: number });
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
    expect(await configRes.json()).toEqual({
      mailConfigured: false,
      captcha: { provider: "none", siteKey: null },
    });

    const alice = await harness.signIn("alice", "Password123!");
    const meRes = await alice.request("/api/me");
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toMatchObject({
      username: "alice",
      deptId: deptAliceId,
      impersonatedBy: null,
    });
  });

  it("returns the Hono 404 response for undeclared authentication routes even with an active Session", async () => {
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
      ["POST", "/api/auth/request-password-reset"],
      ["GET", "/api/auth/reset-password/unused"],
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

  async function currentSession(session: TestSession) {
    const response = await session.request("/api/me");
    expect(response.status).toBe(200);
    return currentSessionResponseSchema.parse(await response.json());
  }

  async function provisionOperator(username: string) {
    const created = await admin.json("/api/users", "POST", {
      email: `${username}@example.com`,
      password: "Password123!",
      name: "Impersonation operator",
      username,
      deptId: deptBobId,
      roleIds: [operatorRoleId],
    });
    expect(created.status).toBe(201);
    return (await created.json()) as { id: string };
  }

  it("returns 403 from authMiddleware when the authenticated user has banned=true", async () => {
    const created = await harness.createUser({
      email: "banned-check@example.com",
      password: "Password123!",
      name: "Banned Check",
      username: "bannedcheck",
    });

    const bannedSession = await harness.signIn("bannedcheck", "Password123!");
    await harness.pool.query("UPDATE sys_users SET banned = true, ban_reason = $1 WHERE id = $2", [
      "Policy violation",
      created.id,
    ]);

    const meRes = await bannedSession.request("/api/me");
    expect(meRes.status).toBe(403);
    const meErr = errorResponseSchema.parse(await meRes.json());
    expect(meErr.code).toBe(ERROR_CODES.FORBIDDEN);
    expect(meErr.messageKey).toBe("errors.userDisabled");
    expect(meErr.message).toBe("该用户已被停用，请联系系统管理员。");
  });

  it("revokes single and all Sessions and bans Users through the next protected request", async () => {
    const bob = await harness.createUser({
      email: "bob@example.com",
      password: "Password123!",
      name: "Bob",
      username: "bob",
      deptId: deptBobId,
    });

    const first = await harness.signIn("bob", "Password123!");
    const second = await harness.signIn("bob", "Password123!");
    const { sessionId } = await currentSession(first);
    expect((await admin.json(`/api/monitor/online/sessions/${sessionId}`, "DELETE")).status).toBe(
      200,
    );
    expect((await first.request("/api/me")).status).toBe(401);
    expect((await second.request("/api/me")).status).toBe(200);

    expect((await admin.json(`/api/users/${bob.id}/status`, "POST", { banned: true })).status).toBe(
      200,
    );
    expect((await second.request("/api/me")).status).toBe(401);
    const blockedSignIn = await harness.app.request("/api/auth/sign-in", {
      method: "POST",
      headers: { "content-type": "application/json", origin: TEST_BASE_URL },
      body: JSON.stringify({ username: "bob", password: "Password123!" }),
    });
    expect(blockedSignIn.status).toBe(403);

    expect(
      (await admin.json(`/api/users/${bob.id}/status`, "POST", { banned: false })).status,
    ).toBe(200);
    const fresh = await harness.signIn("bob", "Password123!");
    expect((await fresh.request("/api/me")).status).toBe(200);
    expect(
      (await admin.json(`/api/monitor/online/users/${bob.id}/sessions`, "DELETE")).status,
    ).toBe(200);
    expect((await fresh.request("/api/me")).status).toBe(401);
  });

  it("uses one non-renewable Impersonation Cookie and restores the same operator Session with a new credential", async () => {
    const { pool } = harness;
    const bob = await harness.createUser({
      email: "simulated@example.com",
      password: "Password123!",
      name: "Simulated User",
      username: "simulated",
      deptId: deptTargetId,
    });
    const operator = await harness.signIn("admin", "Admin123!");
    const original = await currentSession(operator);
    const originalCookie = operator.cookie;
    const notImpersonating = await operator.json("/api/sessions/stop-impersonating", "POST");
    expect(notImpersonating.status).toBe(400);
    expect(errorResponseSchema.parse(await notImpersonating.json()).code).toBe(
      ERROR_CODES.VALIDATION_ERROR,
    );

    const loginLogs = () => pool.query("SELECT COUNT(*)::int AS count FROM sys_login_logs");
    const before = (await loginLogs()).rows;
    // Starting Impersonation can coincide with the original Session's regular renewal.
    await pool.query(
      `UPDATE sys_sessions SET updated_at = now() - INTERVAL '25 hours',
                               expires_at = now() + INTERVAL '5 days'
       WHERE id = $1`,
      [original.sessionId],
    );
    const delayedRead = operator.request("/api/test/session-renewal");
    await delayedReadStarted.promise;
    const started = await operator
      .json(`/api/users/${bob.id}/impersonate`, "POST")
      .finally(releaseDelayedRead.resolve);
    expect(started.status).toBe(200);
    expect(started.headers.getSetCookie()).toHaveLength(1);
    const delayedResponse = await delayedRead;
    expect(delayedResponse.status).toBe(200);
    expect(delayedResponse.headers.getSetCookie()).toEqual([]);
    operator.applyResponse(started);
    expect(operator.jar.size).toBe(1);
    const impersonationCookie = operator.cookie;

    const impersonation = await currentSession(operator);
    expect(impersonation).toMatchObject({
      userId: bob.id,
      username: "simulated",
      deptId: deptTargetId,
      impersonatedBy: original.userId,
    });
    expect((await loginLogs()).rows).toEqual(before);
    const duration = await pool.query<{ lifetime: string; impersonator_session_id: string }>(
      `SELECT EXTRACT(EPOCH FROM expires_at - created_at) AS lifetime, impersonator_session_id
       FROM sys_sessions WHERE id = $1`,
      [impersonation.sessionId],
    );
    expect(Number(duration.rows[0]?.lifetime)).toBeCloseTo(3600, 0);
    expect(duration.rows[0]?.impersonator_session_id).toBe(original.sessionId);

    await pool.query(
      "UPDATE sys_sessions SET updated_at = now() - INTERVAL '25 hours' WHERE id = $1",
      [impersonation.sessionId],
    );
    expect((await operator.request("/api/me")).headers.getSetCookie()).toEqual([]);

    await pool.query("UPDATE sys_sessions SET updated_at = now() WHERE id = $1", [
      original.sessionId,
    ]);
    const restored = await operator.json("/api/sessions/stop-impersonating", "POST");
    expect(restored.status).toBe(200);
    const restoredCookies = restored.headers.getSetCookie();
    expect(restoredCookies).toHaveLength(1);
    expect(Number(restoredCookies[0]?.match(/Max-Age=(\d+)/u)?.[1])).toBeGreaterThan(
      6 * 24 * 60 * 60,
    );
    operator.applyResponse(restored);
    expect(await currentSession(operator)).toEqual(original);
    expect(operator.cookie).not.toBe(originalCookie);
    expect((await loginLogs()).rows).toEqual(before);
    for (const cookie of [originalCookie, impersonationCookie]) {
      expect((await harness.app.request("/api/me", { headers: { cookie } })).status).toBe(401);
    }
  });

  it.each(["target", "operator"] as const)(
    "restores the original Session when the %s needs a password change during Impersonation",
    async (restricted) => {
      const username = `operator_${restricted}`;
      await provisionOperator(username);
      const target = await harness.createUser({
        email: `restricted_${restricted}@example.com`,
        password: "Password123!",
        name: "Target User",
        username: `restricted_${restricted}`,
        deptId: deptTargetId,
      });
      const operator = await harness.signIn(username, "Password123!");
      const original = await currentSession(operator);
      const started = await operator.json(`/api/users/${target.id}/impersonate`, "POST");
      expect(started.status).toBe(200);
      operator.applyResponse(started);
      const impersonationCookie = operator.cookie;

      async function setExpiry(days: number) {
        const response = await admin.json("/api/settings/security", "PATCH", {
          [passwordExpiryDaysSetting.key]: days,
        });
        expect(response.status).toBe(200);
      }

      async function changeExpiredPassword() {
        const stillRestricted = await operator.request("/api/me");
        expect(stillRestricted.status).toBe(403);
        expect(await stillRestricted.json()).toMatchObject({
          messageKey: "errors.passwordChangeRequired",
          messageParams: { action: "changePassword" },
        });
        expect(
          (
            await operator.json("/api/me/password", "POST", {
              currentPassword: "Password123!",
              newPassword: "Changed123!",
            })
          ).status,
        ).toBe(200);
      }
      try {
        if (restricted === "target") {
          await harness.pool.query(
            "UPDATE sys_users SET must_change_password = true WHERE id = $1",
            [target.id],
          );
        } else {
          await harness.pool.query(
            "UPDATE sys_users SET password_changed_at = now() - INTERVAL '2 days' WHERE id = $1",
            [original.userId],
          );
          await setExpiry(1);
        }

        const blocked = await operator.request("/api/me");
        expect(blocked.status).toBe(403);
        expect(await blocked.json()).toMatchObject({
          messageKey: "errors.passwordChangeRequired",
          messageParams: { action: "stopImpersonation" },
        });
        const change = await operator.json("/api/me/password", "POST", {
          currentPassword: "Password123!",
          newPassword: "Changed123!",
        });
        expect(change.status).toBe(403);
        expect(await change.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });

        const restored = await operator.json("/api/sessions/stop-impersonating", "POST");
        expect(restored.status).toBe(200);
        expect(await restored.json()).toEqual(original);
        operator.applyResponse(restored);
        expect(
          (await harness.app.request("/api/me", { headers: { cookie: impersonationCookie } }))
            .status,
        ).toBe(401);
        if (restricted === "operator") await changeExpiredPassword();
        expect(await currentSession(operator)).toEqual(original);
      } finally {
        if (restricted === "operator") await setExpiry(0);
      }
    },
  );

  it("rejects restoration when the original Session expired naturally", async () => {
    const operator = await harness.signIn("admin", "Admin123!");
    const original = await currentSession(operator);
    const target = await harness.createUser({
      email: "original-expired@example.com",
      password: "Password123!",
      name: "Target User",
      username: "original_expired",
      deptId: deptTargetId,
    });
    const started = await operator.json(`/api/users/${target.id}/impersonate`, "POST");
    expect(started.status).toBe(200);
    operator.applyResponse(started);
    await harness.pool.query("UPDATE sys_sessions SET expires_at = now() WHERE id = $1", [
      original.sessionId,
    ]);

    const rejected = await operator.json("/api/sessions/stop-impersonating", "POST");
    expect(rejected.status).toBe(400);
    expect(rejected.headers.getSetCookie()).toEqual([]);
  });

  it.each(["target_ban", "operator_ban", "original_revoke", "password_reset"] as const)(
    "deletes the linked Impersonation Session and publishes SSE on %s",
    async (action) => {
      const username = `actor_${action}`;
      const actor = await provisionOperator(username);
      const target = await harness.createUser({
        email: `${action}@example.com`,
        password: "Password123!",
        name: "Target User",
        username: `target_${action}`,
        deptId: deptTargetId,
      });
      const operator = await harness.signIn(username, "Password123!");
      const original = await currentSession(operator);
      const originalCookie = operator.cookie;
      const started = await operator.json(`/api/users/${target.id}/impersonate`, "POST");
      expect(started.status).toBe(200);
      operator.applyResponse(started);
      const impersonation = await currentSession(operator);
      const stream = await operator.openSseStream();
      try {
        await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
        const operations = {
          target_ban: () => admin.json(`/api/users/${target.id}/status`, "POST", { banned: true }),
          operator_ban: () => admin.json(`/api/users/${actor.id}/status`, "POST", { banned: true }),
          original_revoke: () =>
            admin.json(`/api/monitor/online/sessions/${original.sessionId}`, "DELETE"),
          password_reset: () =>
            admin.json(`/api/users/${actor.id}/reset-password`, "POST", {
              newPassword: "ReplacedPassword123!",
            }),
        };
        expect((await operations[action]()).status).toBe(200);
        await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.SESSION_REVOKED);
        await expect(stream.nextChunk()).rejects.toThrow("SSE stream ended unexpectedly");
        const originalRequest =
          action === "target_ban"
            ? undefined
            : await harness.app.request("/api/me", { headers: { cookie: originalCookie } });
        expect(originalRequest?.status).toBe(action === "target_ban" ? undefined : 401);
        expect((await operator.request("/api/me")).status).toBe(401);
        expect((await operator.json("/api/sessions/stop-impersonating", "POST")).status).toBe(401);
        expect(
          (
            await harness.pool.query("SELECT id FROM sys_sessions WHERE id = $1", [
              impersonation.sessionId,
            ])
          ).rows,
        ).toEqual([]);
      } finally {
        await stream.close();
      }
      if (action !== "target_ban" && action !== "password_reset") return;
      const password = action === "password_reset" ? "ReplacedPassword123!" : "Password123!";
      const signedIn = await harness.signIn(username, password);
      expect((await currentSession(signedIn)).userId).toBe(actor.id);
    },
  );

  it("persists Session and Login Log cleanly when a trusted proxy forwards zoned IPv6 and standard IPv6 addresses", async () => {
    await harness.createUser({
      email: "ipv6-zone@example.com",
      password: "Password123!",
      name: "IPv6 Zone User",
      username: "ipv6_zone_user",
      deptId: deptTargetId,
    });

    for (const [forwarded, expectedIp] of [
      ["fe80::1%eth0, 127.0.0.1", "fe80::1"],
      ["fe80::1%eth0:1, 127.0.0.1", "fe80::1"],
      ["2001:db8::3, 127.0.0.1", "2001:db8::3"],
    ] as const) {
      const response = await harness.app.request("/api/auth/sign-in", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": forwarded,
        },
        body: JSON.stringify({
          username: "ipv6_zone_user",
          password: "Password123!",
        }),
      });
      expect(response.status).toBe(200);

      const sessionRows = await harness.pool.query<{ ip_address: string }>(
        `SELECT ip_address FROM sys_sessions
         WHERE user_id = (SELECT id FROM sys_users WHERE username = 'ipv6_zone_user')
         ORDER BY created_at DESC LIMIT 1`,
      );
      expect(sessionRows.rows[0]?.ip_address).toBe(expectedIp);

      const loginRows = await harness.pool.query<{ ip: string; status: string }>(
        `SELECT ip, status FROM sys_login_logs
         WHERE username = 'ipv6_zone_user'
         ORDER BY id DESC LIMIT 1`,
      );
      expect(loginRows.rows[0]).toEqual({ ip: expectedIp, status: "success" });
    }
  });
});
