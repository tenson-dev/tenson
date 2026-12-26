import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS, REDACTED_VALUE } from "@tenson/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createOpenAPIApp } from "../../../src/lib/http/openapi";
import { logger } from "../../../src/lib/infra/observability";
import { createAuditMiddlewareFactory, recordAuditDiff } from "../../../src/middlewares/audit";
import { authzSnapshotKey } from "../../../src/modules/authz/service";
import { spyOnCacheInvalidation } from "../../support/cache-invalidation";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";

describe("Spec 05-02 — Dual-Layer Audit Log, Impersonation Attribution & Log Query APIs", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("filters Audit Logs and Login Logs at the requested microsecond and UTC offset", async () => {
    const session = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const createdAt = sql`'2026-03-08T05:00:00.123456Z'::timestamptz`;
    await harness.db.insert(schema.sysAuditLogs).values({
      action: "test:microtime",
      method: "POST",
      path: "/test",
      durationMs: 1,
      statusCode: 200,
      createdAt,
    });
    await harness.db.insert(schema.sysLoginLogs).values({
      username: "microtime",
      status: "success",
      createdAt,
    });

    const query = new URLSearchParams({
      startAt: "2026-03-08T13:00:00.123456+08:00",
      endAt: "2026-03-08T05:00:00.123456Z",
    });
    for (const path of ["/api/logs/audit", "/api/logs/login"]) {
      const response = await session.request(path + "?" + query);
      expect(await response.json()).toMatchObject({ total: 1 });
    }
  });

  it("captures mutations with redacted request/Diff payloads and never stores plaintext passwords or secrets", async () => {
    const adminSession = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");

    // 1. Create a Role (core entity Diff: before=null, after=Role)
    const createRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "audit_test_role",
      name: "审计测试角色",
      dataScope: DATA_SCOPES.SELF,
      status: "active",
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      customDeptIds: [],
    });
    expect(createRoleRes.status).toBe(201);
    const createdRole = (await createRoleRes.json()) as { id: number; name: string };

    // 2. Update the Role (core entity Diff: before vs after)
    const updateRoleRes = await adminSession.json(`/api/roles/${createdRole.id}`, "PATCH", {
      name: "审计测试角色-已改名",
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_CONFIG_UPDATE],
    });
    expect(updateRoleRes.status).toBe(200);

    // 3. Create a User with a secret password (must be redacted in audit payload!)
    const secretPassword = "UltraSecretPassword!9876";
    const createUserRes = await adminSession.json("/api/users", "POST", {
      username: "audit_target_user",
      name: "审计目标用户",
      email: "audit_target@example.com",
      password: secretPassword,
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [createdRole.id],
    });
    expect(createUserRes.status).toBe(201);
    const createdUser = (await createUserRes.json()) as { id: string; username: string };

    // 4. Reset password (newPassword must be redacted!)
    const resetSecret = "AnotherTopSecret!4321";
    const resetRes = await adminSession.json(
      `/api/users/${createdUser.id}/reset-password`,
      "POST",
      { newPassword: resetSecret },
    );
    expect(resetRes.status).toBe(200);

    // 5. Create & update a sensitive System Config (configValue for smtp.password must be redacted!)
    const smtpSecret = "SmtpSuperSecretValue#99";
    const createConfigRes = await adminSession.json("/api/configs", "POST", {
      configKey: "smtp.password",
      name: "SMTP 密码",
      configValue: smtpSecret,
      isBuiltin: false,
      remark: "test secret config",
    });
    expect(createConfigRes.status).toBe(201);
    const createdConfig = (await createConfigRes.json()) as { id: number };

    const updatedSmtpSecret = "SmtpRotatedSecretValue#100";
    const updateConfigRes = await adminSession.json(`/api/configs/${createdConfig.id}`, "PATCH", {
      configValue: updatedSmtpSecret,
    });
    expect(updateConfigRes.status).toBe(200);

    // Failed PATCH on a built-in sensitive config MUST ALSO never leak configValue into sys_audit_logs
    const builtinSecret = "BuiltinApiSecret#409";
    const builtinConfigRes = await adminSession.json("/api/configs", "POST", {
      configKey: "aws.api.key",
      name: "AWS API Key",
      configValue: "InitialAwsKey#1",
      isBuiltin: true,
    });
    expect(builtinConfigRes.status).toBe(201);
    const builtinConfig = (await builtinConfigRes.json()) as { id: number };

    const failedPatchRes = await adminSession.json(`/api/configs/${builtinConfig.id}`, "PATCH", {
      isBuiltin: false,
      configValue: builtinSecret,
    });
    expect(failedPatchRes.status).toBe(409);

    // 6. Create & rename a Department (core entity Diff)
    const createDeptRes = await adminSession.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "审计部",
      sortOrder: 99,
      status: "active",
    });
    expect(createDeptRes.status).toBe(201);
    const createdDept = (await createDeptRes.json()) as { id: number };

    const updateDeptRes = await adminSession.json(`/api/departments/${createdDept.id}`, "PATCH", {
      name: "信息安全审计部",
    });
    expect(updateDeptRes.status).toBe(200);

    // Verify raw DB rows contain zero plaintext secrets anywhere
    const allLogs = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .orderBy(desc(schema.sysAuditLogs.id));

    const serializedAll = JSON.stringify(allLogs);
    expect(serializedAll).not.toContain(secretPassword);
    expect(serializedAll).not.toContain(resetSecret);
    expect(serializedAll).not.toContain(smtpSecret);
    expect(serializedAll).not.toContain(updatedSmtpSecret);
    expect(serializedAll).not.toContain(builtinSecret);

    // Verify Role update Diff via GET /api/logs/audit + GET /api/logs/audit/{id}
    const listRes = await adminSession.request("/api/logs/audit?action=system:role:update");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: number; action: string; hasDiff: boolean; statusCode: number }>;
      total: number;
    };
    expect(listBody.total).toBeGreaterThanOrEqual(1);
    const roleUpdateLog = listBody.items[0]!;
    expect(roleUpdateLog.hasDiff).toBe(true);
    expect(roleUpdateLog.statusCode).toBe(200);
    expect(roleUpdateLog).not.toHaveProperty("payload");

    const detailRes = await adminSession.request(`/api/logs/audit/${roleUpdateLog.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      payload: {
        before: { name: string; permissionCodes: string[] };
        after: { name: string; permissionCodes: string[] };
      };
    };
    expect(detail).toMatchObject(roleUpdateLog);
    expect(detail.payload.before.name).toBe("审计测试角色");
    expect(detail.payload.after.name).toBe("审计测试角色-已改名");
    expect(detail.payload.after.permissionCodes).toContain(PERMISSIONS.SYSTEM_CONFIG_UPDATE);

    // Verify User create log has password redacted
    const userCreateLog = allLogs.find((row) => row.action === "system:user:create");
    expect(userCreateLog).toBeDefined();
    expect((userCreateLog?.payload?.request as { password?: string })?.password).toBe(
      REDACTED_VALUE,
    );

    // Verify Config update log (200) has configValue redacted in request, before, and after
    const configUpdateLog = allLogs.find(
      (row) => row.action === "system:config:update" && row.statusCode === 200,
    );
    expect(configUpdateLog).toBeDefined();
    expect((configUpdateLog?.payload?.request as { configValue?: string })?.configValue).toBe(
      REDACTED_VALUE,
    );
    expect((configUpdateLog?.payload?.before as { configValue?: string })?.configValue).toBe(
      REDACTED_VALUE,
    );
    expect((configUpdateLog?.payload?.after as { configValue?: string })?.configValue).toBe(
      REDACTED_VALUE,
    );

    // Verify failed Config update log (409) ALSO redacted request.configValue and never leaked internal directives into payload.meta
    const failedConfigUpdateLog = allLogs.find(
      (row) => row.action === "system:config:update" && row.statusCode === 409,
    );
    expect(failedConfigUpdateLog).toBeDefined();
    expect((failedConfigUpdateLog?.payload?.request as { configValue?: string })?.configValue).toBe(
      REDACTED_VALUE,
    );
    expect(failedConfigUpdateLog?.payload?.meta).toBeUndefined();
    expect(configUpdateLog?.payload?.meta).toBeUndefined();

    // Verify Department update Diff
    const deptUpdateLog = allLogs.find((row) => row.action === "system:dept:update");
    expect((deptUpdateLog?.payload?.before as { name?: string })?.name).toBe("审计部");
    expect((deptUpdateLog?.payload?.after as { name?: string })?.name).toBe("信息安全审计部");
  });

  it("attributes impersonated writes to both userId and impersonatedBy, and forbids impersonating Super Admin", async () => {
    const adminSession = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");

    // Create a Role with config create + impersonate permissions so both operator & target flows can be verified
    const roleRes = await adminSession.json("/api/roles", "POST", {
      code: "impersonation_test_role",
      name: "模拟测试角色",
      dataScope: DATA_SCOPES.ALL,
      status: "active",
      permissionCodes: [
        PERMISSIONS.SYSTEM_CONFIG_CREATE,
        PERMISSIONS.SYSTEM_USER_IMPERSONATE,
        PERMISSIONS.SYSTEM_USER_LIST,
      ],
      customDeptIds: [],
    });
    expect(roleRes.status).toBe(201);
    const role = (await roleRes.json()) as { id: number };

    const targetRes = await adminSession.json("/api/users", "POST", {
      username: "impersonated_worker",
      name: "被模拟用户",
      email: "impersonated_worker@example.com",
      password: "WorkerPassword123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [role.id],
    });
    expect(targetRes.status).toBe(201);
    const targetUser = (await targetRes.json()) as { id: string };

    // Non-Super Admin attempting to impersonate Super Admin MUST receive 403
    const workerSession = await harness.signIn("impersonated_worker", "WorkerPassword123!");
    const forbiddenImpRes = await workerSession.json(
      `/api/users/${harness.seeded!.superAdminUserId}/impersonate`,
      "POST",
    );
    expect(forbiddenImpRes.status).toBe(403);

    // Super Admin starts impersonating targetUser
    const startImpRes = await adminSession.json(`/api/users/${targetUser.id}/impersonate`, "POST");
    expect(startImpRes.status).toBe(200);
    adminSession.applyResponse(startImpRes);

    // Perform a write mutation while impersonating
    const createConfigRes = await adminSession.json("/api/configs", "POST", {
      configKey: "impersonated.action.flag",
      name: "模拟操作标记",
      configValue: "yes",
      isBuiltin: false,
    });
    expect(createConfigRes.status).toBe(201);

    // Stop impersonating to restore Super Admin session
    const stopRes = await adminSession.json("/api/sessions/stop-impersonating", "POST");
    expect(stopRes.status).toBe(200);
    adminSession.applyResponse(stopRes);

    // Query Audit Logs filtered by impersonatedOnly=true
    const impLogsRes = await adminSession.request(
      "/api/logs/audit?impersonatedOnly=true&action=system:config:create",
    );
    expect(impLogsRes.status).toBe(200);
    const impLogs = (await impLogsRes.json()) as {
      items: Array<{
        userId: string;
        impersonatedBy: string | null;
        impersonatedByUsername: string | null;
        username: string | null;
        action: string;
      }>;
      total: number;
    };
    expect(impLogs.total).toBeGreaterThanOrEqual(1);
    const matched = impLogs.items.find((item) => item.userId === targetUser.id);
    expect(matched).toBeDefined();
    expect(matched?.impersonatedBy).toBe(harness.seeded!.superAdminUserId);
    expect(matched?.impersonatedByUsername).toBe(harness.seeded!.superAdminUsername);
    expect(matched?.username).toBe("impersonated_worker");
  });

  it("enforces log:audit:list & log:login:list RBAC and serves Login Logs with filters", async () => {
    const adminSession = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");

    // Trigger a failed login so sys_login_logs has both success and failure records
    await harness.app.request("/api/auth/sign-in", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "x-forwarded-for": "198.51.100.77",
      },
      body: JSON.stringify({
        username: harness.seeded!.superAdminUsername,
        password: "WrongPassword999!",
      }),
    });

    const loginLogsRes = await adminSession.request("/api/logs/login?status=failure");
    expect(loginLogsRes.status).toBe(200);
    const loginLogs = (await loginLogsRes.json()) as {
      items: Array<{ username: string; status: string; failReason: string | null }>;
      total: number;
    };
    expect(loginLogs.total).toBeGreaterThanOrEqual(1);
    expect(loginLogs.items[0]?.status).toBe("failure");

    // Create a low-privilege User without log:* permissions
    const lowRoleRes = await adminSession.json("/api/roles", "POST", {
      code: "no_logs_role",
      name: "无日志权限角色",
      dataScope: DATA_SCOPES.SELF,
      status: "active",
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      customDeptIds: [],
    });
    expect(lowRoleRes.status).toBe(201);
    const lowRole = (await lowRoleRes.json()) as { id: number };

    const lowUserRes = await adminSession.json("/api/users", "POST", {
      username: "no_logs_user",
      name: "无日志权限用户",
      email: "no_logs_user@example.com",
      password: "NoLogsPassword123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [lowRole.id],
    });
    expect(lowUserRes.status).toBe(201);

    const lowSession = await harness.signIn("no_logs_user", "NoLogsPassword123!");
    expect((await lowSession.request("/api/logs/audit")).status).toBe(403);
    expect((await lowSession.request("/api/logs/audit/1")).status).toBe(403);
    expect((await lowSession.request("/api/logs/login")).status).toBe(403);
  });

  it("never aborts the main business response when audit DB persistence fails", async () => {
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const brokenDb = {
        insert: () => ({
          values: async () => {
            throw new Error("Simulated PG outage during audit insert");
          },
        }),
      } as unknown as typeof harness.db;

      const audit = createAuditMiddlewareFactory({ db: brokenDb });
      const testApp = createOpenAPIApp();
      testApp.post("/test-write", audit("test:write"), (c) => {
        recordAuditDiff({ before: { v: 1 }, after: { v: 2 } });
        return c.json({ ok: true }, 201);
      });

      const res = await testApp.request("/test-write", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "hello", password: "secret" }),
      });

      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ ok: true });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({ action: "test:write", statusCode: 201 }),
        "[audit-log] Failed to persist audit record",
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("captures AsyncLocalStorage Audit Diff even if a post-commit step throws, and records clearedKeys on config cache refresh", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const refreshRes = await admin.request("/api/configs/refresh-cache", { method: "POST" });
    expect(refreshRes.status).toBe(200);

    const [refreshAudit] = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "system:config:refresh-cache"))
      .orderBy(desc(schema.sysAuditLogs.id))
      .limit(1);
    expect(refreshAudit?.payload?.meta).toEqual(
      expect.objectContaining({ clearedKeys: expect.any(Number) }),
    );

    const created = await admin.json("/api/roles", "POST", {
      code: "audit_redis_failure",
      name: "Before",
      dataScope: DATA_SCOPES.SELF,
    });
    expect(created.status).toBe(201);
    const role = (await created.json()) as { id: number };
    const user = await harness.createUser({
      username: "audit_invalidation_user",
      email: "audit_invalidation_user@example.com",
      name: "Audit invalidation",
      password: "Fixture123!",
    });
    await harness.db.insert(schema.sysUserRoles).values({ roleId: role.id, userId: user.id });

    let committedAudit: schema.AuditLogRow | undefined;
    const outage = spyOnCacheInvalidation(harness.redis).mockImplementation(
      async (_count, _generation, ...keys) => {
        expect(keys).toContain(authzSnapshotKey(user.id));
        const [log] = await harness.db
          .select()
          .from(schema.sysAuditLogs)
          .where(
            and(
              eq(schema.sysAuditLogs.action, "system:role:update"),
              eq(schema.sysAuditLogs.path, `/api/roles/${role.id}`),
            ),
          );
        committedAudit = log;
        throw new Error("Simulated post-commit Redis outage");
      },
    );
    try {
      expect((await admin.json(`/api/roles/${role.id}`, "PATCH", { name: "After" })).status).toBe(
        500,
      );
      expect(committedAudit?.payload).toMatchObject({
        before: { name: "Before" },
        after: { name: "After" },
      });
      expect(
        await harness.db.$count(
          schema.sysAuditLogs,
          eq(schema.sysAuditLogs.path, `/api/roles/${role.id}`),
        ),
      ).toBe(1);
    } finally {
      outage.mockRestore();
    }
  });

  it("includes the last microseconds of a Shanghai day and excludes the next midnight", async () => {
    const session = await harness.signIn(harness.seeded!.superAdminUsername, "Admin123!");
    const times = [
      "2026-12-12T15:59:59.999000Z",
      "2026-12-12T15:59:59.999500Z",
      "2026-12-12T16:00:00.000000Z",
    ];
    await harness.db.insert(schema.sysLoginLogs).values(
      times.map((timestamp, i) => ({
        username: "day_boundary_" + i,
        status: "success" as const,
        createdAt: sql`${timestamp}::timestamptz`,
      })),
    );
    const filters = new URLSearchParams({
      keyword: "day_boundary",
      startAt: "2026-12-11T16:00:00Z",
      endBefore: "2026-12-12T16:00:00Z",
    });
    const response = await session.request("/api/logs/login?" + filters);
    expect(await response.json()).toMatchObject({
      total: 2,
      items: [{ username: "day_boundary_1" }, { username: "day_boundary_0" }],
    });
  });
});
