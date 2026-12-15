import { schema } from "@workspace/db";
import { REALTIME_EVENT_TYPES, REDACTED_VALUE } from "@workspace/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

describe("个人中心", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  async function provisionUser(admin: TestSession, username: string, password: string) {
    const created = await admin.json("/api/users", "POST", {
      username,
      email: `${username}@example.com`,
      name: "原姓名",
      password,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(created.status).toBe(201);
    return ((await created.json()) as { id: string }).id;
  }

  it("允许没有额外 Permission 的 User 修改本人资料并查看脱敏手机号", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const userId = await provisionUser(admin, "profile_user", "Profile123!");
    const user = await harness.signIn("profile_user", "Profile123!");
    expect(
      (
        await user.json("/api/me/profile", "PATCH", {
          name: "此姓名不应落库",
          username: "new_username",
          email: "new@example.com",
          deptId: null,
          roleIds: [1],
          banned: true,
        })
      ).status,
    ).toBe(400);

    const result = await user.json("/api/me/profile", "PATCH", {
      name: "新姓名",
      phone: "138-1234-8888",
    });
    expect(result.status).toBe(200);
    const profile = await user.request("/api/me");
    expect(profile.status).toBe(200);
    const details = await profile.json();
    expect(details).toMatchObject({
      username: "profile_user",
      name: "新姓名",
      email: "profile_user@example.com",
      phoneMasked: "138****8888",
      hasPhone: true,
      roleNames: [],
    });
    expect(details).not.toHaveProperty("phoneEncrypted");
    expect(details).not.toHaveProperty("phoneHash");
    const [raw] = await harness.db
      .select({
        phoneEncrypted: schema.sysUsers.phoneEncrypted,
        phoneHash: schema.sysUsers.phoneHash,
      })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, userId));
    expect(raw?.phoneEncrypted).toMatch(/^v1:/u);
    expect(raw?.phoneEncrypted).not.toContain("13812348888");
    expect(raw?.phoneHash).toMatch(/^v1:16:[a-f0-9]{4}$/u);
    const logs = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(
        and(
          eq(schema.sysAuditLogs.userId, userId),
          eq(schema.sysAuditLogs.action, "me:profile:update"),
          eq(schema.sysAuditLogs.statusCode, 200),
        ),
      );
    expect(logs).toHaveLength(1);
    expect(logs[0]?.payload).toMatchObject({ request: { phone: REDACTED_VALUE } });
    const cleared = await user.json("/api/me/profile", "PATCH", { phone: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ hasPhone: false, phoneMasked: null });
  });

  it("保存部分 Locale 和 Time Zone 偏好并记录 Audit Log", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const userId = await provisionUser(admin, "regional_user", "Regional123!");
    const user = await harness.signIn("regional_user", "Regional123!");
    expect(await (await user.request("/api/me")).json()).toMatchObject({
      locale: null,
      timezone: null,
    });

    const save = await user.json("/api/me/preferences", "PATCH", {
      locale: "ja-JP",
      timezone: "UTC",
    });
    expect(save.status).toBe(200);
    expect(await save.json()).toMatchObject({ locale: "ja-JP", timezone: "UTC" });

    const anotherDevice = await harness.signIn("regional_user", "Regional123!");
    const read = await anotherDevice.request("/api/me", {
      headers: { "x-browser-accept-language": "zh-CN" },
    });
    expect(read.headers.get("content-language")).toBe("ja-JP");
    expect(await read.json()).toMatchObject({ locale: "ja-JP", timezone: "UTC" });

    anotherDevice.jar.set("admin-locale", "en-US");
    const cookieRead = await anotherDevice.request("/api/me", {
      headers: { "x-browser-accept-language": "ja-JP" },
    });
    expect(cookieRead.headers.get("content-language")).toBe("en-US");
    const explicitRead = await anotherDevice.request("/api/me", {
      headers: { "accept-language": "ja;q=0.9, en;q=0.2" },
    });
    expect(explicitRead.headers.get("content-language")).toBe("ja-JP");

    for (const body of [{}, { timezone: "+05:00" }, { locale: "fr-FR" }]) {
      expect((await user.json("/api/me/preferences", "PATCH", body)).status).toBe(400);
    }
    const cleared = await user.json("/api/me/preferences", "PATCH", { timezone: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ locale: "ja-JP", timezone: null });

    const audit = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(
        and(
          eq(schema.sysAuditLogs.userId, userId),
          eq(schema.sysAuditLogs.action, "me:preferences:update"),
          eq(schema.sysAuditLogs.statusCode, 200),
        ),
      );
    expect(audit).toHaveLength(2);
    expect(audit.map(({ payload }) => payload)).toContainEqual(
      expect.objectContaining({
        before: { locale: null, timezone: null },
        after: { locale: "ja-JP", timezone: "UTC" },
      }),
    );
  });

  it("从本人设备列表远程退出其他 Session，并保留当前设备", async () => {
    const current = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const other = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const response = await current.request("/api/me/sessions");
    expect(response.status).toBe(200);
    const sessions = (await response.json()) as { items: { id: string; isCurrent: boolean }[] };
    const currentDevice = sessions.items.find((item) => item.isCurrent);
    const otherMe = (await (await other.request("/api/me")).json()) as { sessionId: string };
    expect(sessions.items).toContainEqual(
      expect.objectContaining({ id: otherMe.sessionId, isCurrent: false }),
    );
    expect((await current.json(`/api/me/sessions/${currentDevice!.id}`, "DELETE")).status).toBe(
      400,
    );
    const unrelatedUsername = "unrelated_session_user";
    await provisionUser(current, unrelatedUsername, "OtherUser123!");
    const unrelated = await harness.signIn(unrelatedUsername, "OtherUser123!");
    const { sessionId: unrelatedSessionId } = (await (
      await unrelated.request("/api/me")
    ).json()) as { sessionId: string };
    expect((await current.json(`/api/me/sessions/${unrelatedSessionId}`, "DELETE")).status).toBe(
      404,
    );

    const stream = await other.openSseStream();
    try {
      expect((await current.json(`/api/me/sessions/${otherMe.sessionId}`, "DELETE")).status).toBe(
        200,
      );
      const event = await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.SESSION_REVOKED);
      expect(event.payload.sessionId).toBe(otherMe.sessionId);
      const [deleted] = await harness.db
        .select({ id: schema.sysSessions.id })
        .from(schema.sysSessions)
        .where(eq(schema.sysSessions.id, otherMe.sessionId));
      expect(deleted).toBeUndefined();
      expect((await other.request("/api/me")).status).toBe(401);
      expect((await current.request("/api/me")).status).toBe(200);
    } finally {
      await stream.close();
    }
    const another = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    expect((await current.json("/api/me/sessions/revoke-others", "POST")).status).toBe(200);
    expect((await another.request("/api/me")).status).toBe(401);
    expect((await unrelated.request("/api/me")).status).toBe(200);
    expect((await current.request("/api/me")).status).toBe(200);
  });

  it("吊销其他 Session 失败时回滚密码更新", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const username = "transaction_password_user";
    const currentPassword = "Original123!";
    await provisionUser(admin, username, currentPassword);
    const current = await harness.signIn(username, currentPassword);
    const other = await harness.signIn(username, currentPassword);

    await harness.pool.query(`
      CREATE FUNCTION fail_test_session_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'test Session deletion failure';
      END;
      $$;
      CREATE TRIGGER fail_test_session_delete BEFORE DELETE ON sys_sessions
        FOR EACH ROW EXECUTE FUNCTION fail_test_session_delete();
    `);
    try {
      const result = await current.json("/api/me/password", "POST", {
        currentPassword,
        newPassword: "Replaced123!",
      });
      expect(result.status).toBe(500);
      expect((await other.request("/api/me")).status).toBe(200);
      await harness.signIn(username, currentPassword);
    } finally {
      await harness.pool.query(`
        DROP TRIGGER fail_test_session_delete ON sys_sessions;
        DROP FUNCTION fail_test_session_delete();
      `);
    }
  });

  it("校验旧密码，默认退出其他 Session，并在取消勾选时保留它们", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const userId = await provisionUser(admin, "password_user", "Initial123!");

    const current = await harness.signIn("password_user", "Initial123!");
    const other = await harness.signIn("password_user", "Initial123!");
    const update = (currentPassword: string, newPassword: string, revokeOtherSessions?: boolean) =>
      current.json("/api/me/password", "POST", {
        currentPassword,
        newPassword,
        revokeOtherSessions,
      });
    expect((await update("Incorrect123!", "NewPass123!")).status).toBe(400);
    expect((await update("Initial123!", "password")).status).toBe(400);
    expect((await update("Initial123!", "Initial123!")).status).toBe(400);

    expect((await update("Initial123!", "NewPass123!", false)).status).toBe(200);
    expect((await other.request("/api/me")).status).toBe(200);
    const stream = await other.openSseStream();
    try {
      expect((await update("NewPass123!", "Changed123!")).status).toBe(200);
      await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.SESSION_REVOKED);
      expect((await other.request("/api/me")).status).toBe(401);
      expect((await current.request("/api/me")).status).toBe(200);
      await harness.signIn("password_user", "Changed123!");
    } finally {
      await stream.close();
    }
    const logs = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(
        and(
          eq(schema.sysAuditLogs.userId, userId),
          eq(schema.sysAuditLogs.action, "me:password:change"),
          eq(schema.sysAuditLogs.statusCode, 200),
        ),
      );
    expect(logs).toHaveLength(2);
    expect(logs[0]?.payload).toMatchObject({
      request: { currentPassword: REDACTED_VALUE, newPassword: REDACTED_VALUE },
    });
  });

  it("并发改密仅允许第一个持有旧密码摘要的请求提交", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const userId = await provisionUser(admin, "concurrent_password_user", "Initial123!");
    const browser = await harness.signIn("concurrent_password_user", "Initial123!");
    const blocker = await harness.pool.connect();
    let requests: Promise<Response>[] = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM sys_users WHERE id = $1 FOR UPDATE", [userId]);
      requests = ["Changed123!", "Changed456!"].map((newPassword) =>
        browser.json("/api/me/password", "POST", {
          currentPassword: "Initial123!",
          newPassword,
          revokeOtherSessions: false,
        }),
      );
      await waitForCondition(async () => {
        const { rows } = await harness.pool.query<{ waiting: number }>(
          "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'select%password_hash%sys_users%for update%'",
        );
        return rows[0]?.waiting === 2;
      }, 5000);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    expect((await Promise.all(requests)).map((res) => res.status).sort((a, b) => a - b)).toEqual([
      200, 400,
    ]);
  });

  it("模拟登录可以读本人设置，所有自助写操作均被拦截", async () => {
    const admin = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const targetId = await provisionUser(admin, "impersonation_target", "Original123!");
    const target = await harness.signIn("impersonation_target", "Original123!");
    const { sessionId } = (await (await target.request("/api/me")).json()) as { sessionId: string };
    expect(
      (
        await target.json("/api/me/preferences", "PATCH", {
          locale: "ja-JP",
          timezone: "Asia/Tokyo",
        })
      ).status,
    ).toBe(200);
    admin.jar.set("admin-locale", "en-US");
    admin.jar.set("admin-timezone", "UTC");
    const switched = admin.applyResponse(
      await admin.json(`/api/users/${targetId}/impersonate`, "POST"),
    );
    expect(switched.status).toBe(200);
    const simulatedMe = await admin.request("/api/me");
    expect(simulatedMe.status).toBe(200);
    expect(simulatedMe.headers.get("content-language")).toBe("en-US");
    const sessions = await admin.request("/api/me/sessions");
    expect(await sessions.json()).toMatchObject({
      items: [{ id: sessionId, isCurrent: false }],
    });

    const writes = [
      ["/api/me/profile", "PATCH", { name: "变更尝试" }],
      ["/api/me/preferences", "PATCH", { locale: "zh-CN", timezone: null }],
      [
        "/api/me/password",
        "POST",
        { currentPassword: "Original123!", newPassword: "Different123!" },
      ],
      [`/api/me/sessions/${sessionId}`, "DELETE", undefined],
      ["/api/me/sessions/revoke-others", "POST", undefined],
    ] as const;
    for (const [path, method, body] of writes) {
      expect((await admin.json(path, method, body)).status, path).toBe(403);
    }
    const profile = await target.request("/api/me");
    expect(await profile.json()).toMatchObject({
      name: "原姓名",
      locale: "ja-JP",
      timezone: "Asia/Tokyo",
    });
    const revoked = await target.json("/api/me/sessions/revoke-others", "POST");
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ revokedCount: 1 });
    expect((await admin.request("/api/me")).status).toBe(401);
    expect((await target.request("/api/me")).status).toBe(200);
  });
});
