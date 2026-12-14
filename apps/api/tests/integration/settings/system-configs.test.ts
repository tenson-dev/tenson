import { schema } from "@workspace/db";
import { ERROR_CODES, errorResponseSchema, REDACTED_VALUE } from "@workspace/shared";
import { exportRetentionDaysSetting, logRetentionDaysSettings } from "@workspace/shared/settings";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { configCacheKey, createConfigValues } from "../../../src/modules/configs/values";
import { createSettingsReader } from "../../../src/modules/settings/reader";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../../support/harness";

describe("Spec 04-03 — System Config CRUD, built-in protection, Redis cache invalidation & guards (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let rootDeptId: number;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
    rootDeptId = harness.seeded!.rootDepartment.id;
    admin = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("reads System Config overrides via Redis cache, enforces built-in & unique guards, invalidates cache on writes, and refreshes via SCAN", async () => {
    // 1. A registered setting appears in the raw list only after its first override.
    const listRes = await admin.request("/api/configs?isBuiltin=true");
    expect(listRes.status).toBe(200);
    const listPayload = (await listRes.json()) as {
      items: Array<{ id: number; configKey: string; configValue: string; isBuiltin: boolean }>;
      total: number;
    };
    expect(listPayload.items.some((item) => item.configKey === "sys.name")).toBe(false);
    const createManaged = await admin.json("/api/configs", "POST", {
      configKey: "sys.name",
      name: "站点名称",
      configValue: "TanStack Admin",
      isBuiltin: false,
    });
    expect(createManaged.status).toBe(201);
    const sysNameConfig = (await createManaged.json()) as { id: number };
    expect(sysNameConfig).toMatchObject({ isBuiltin: true, managedGroup: "general" });

    // 2. Built-in System Config cannot be deleted, renamed, or downgraded to non-built-in
    const deleteBuiltinRes = await admin.request(`/api/configs/${sysNameConfig.id}`, {
      method: "DELETE",
    });
    expect(deleteBuiltinRes.status).toBe(409);
    expect(errorResponseSchema.parse(await deleteBuiltinRes.json()).code).toBe(
      ERROR_CODES.CONFLICT,
    );

    const renameBuiltinRes = await admin.json(`/api/configs/${sysNameConfig.id}`, "PATCH", {
      configKey: "sys.name.renamed",
    });
    expect(renameBuiltinRes.status).toBe(409);

    const downgradeBuiltinRes = await admin.json(`/api/configs/${sysNameConfig.id}`, "PATCH", {
      isBuiltin: false,
    });
    expect(downgradeBuiltinRes.status).toBe(409);

    // 3. Updating built-in value succeeds and immediately invalidates Redis cache
    const warmSysName = await admin.request("/api/configs/by-key/sys.name");
    expect(warmSysName.status).toBe(200);
    expect(await harness.redis.get(configCacheKey("sys.name"))).toBeTruthy();

    const updateBuiltinRes = await admin.json(`/api/configs/${sysNameConfig.id}`, "PATCH", {
      configValue: "TanStack Admin Pro",
    });
    expect(updateBuiltinRes.status).toBe(200);
    const updatedBuiltin = (await updateBuiltinRes.json()) as {
      configValue: string;
      updatedByName: string | null;
    };
    expect(updatedBuiltin.configValue).toBe("TanStack Admin Pro");
    expect(updatedBuiltin.updatedByName).toBeTruthy();
    expect(await harness.redis.get(configCacheKey("sys.name"))).toBeNull();

    const afterUpdateLookup = await admin.request("/api/configs/by-key/sys.name");
    expect(afterUpdateLookup.status).toBe(200);
    expect(((await afterUpdateLookup.json()) as { configValue: string }).configValue).toBe(
      "TanStack Admin Pro",
    );

    // 4. Create custom System Config, reject duplicate configKey (409), rename with dual cache invalidation, and delete
    const createRes = await admin.json("/api/configs", "POST", {
      configKey: "biz.order.autoCloseMinutes",
      name: "订单自动关闭分钟数",
      configValue: "30",
      isBuiltin: false,
      remark: "未支付订单超时自动关闭阈值",
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number; configKey: string };

    const dupRes = await admin.json("/api/configs", "POST", {
      configKey: "biz.order.autoCloseMinutes",
      name: "重复参数键",
      configValue: "60",
    });
    expect(dupRes.status).toBe(409);
    expect(errorResponseSchema.parse(await dupRes.json()).code).toBe(ERROR_CODES.CONFLICT);

    // Warm custom key cache, then update configKey & value
    const customLookup1 = await admin.request("/api/configs/by-key/biz.order.autoCloseMinutes");
    expect(customLookup1.status).toBe(200);
    expect(await harness.redis.get(configCacheKey("biz.order.autoCloseMinutes"))).toBeTruthy();

    const patchCustomRes = await admin.json(`/api/configs/${created.id}`, "PATCH", {
      configKey: "biz.order.timeoutMinutes",
      configValue: "45",
    });
    expect(patchCustomRes.status).toBe(200);
    expect(await harness.redis.get(configCacheKey("biz.order.autoCloseMinutes"))).toBeNull();
    expect(await harness.redis.get(configCacheKey("biz.order.timeoutMinutes"))).toBeNull();

    const oldKeyRes = await admin.request("/api/configs/by-key/biz.order.autoCloseMinutes");
    expect(oldKeyRes.status).toBe(404);

    const newKeyRes = await admin.request("/api/configs/by-key/biz.order.timeoutMinutes");
    expect(newKeyRes.status).toBe(200);
    expect(((await newKeyRes.json()) as { configValue: string }).configValue).toBe("45");

    // 4b. Renaming a custom config onto an existing configKey is rejected with 409 CONFLICT
    const renameConflictRes = await admin.json(`/api/configs/${created.id}`, "PATCH", {
      configKey: "sys.name",
    });
    expect(renameConflictRes.status).toBe(409);

    // 4c. Keyword and isBuiltin=false filters return only matching custom configs
    const customListRes = await admin.request(
      "/api/configs?isBuiltin=false&keyword=timeoutMinutes",
    );
    expect(customListRes.status).toBe(200);
    const customList = (await customListRes.json()) as {
      items: Array<{ configKey: string; isBuiltin: boolean }>;
    };
    expect(customList.items).toEqual([
      expect.objectContaining({ configKey: "biz.order.timeoutMinutes", isBuiltin: false }),
    ]);

    // 5. Manual refresh-cache clears all {config}:key:* keys via SCAN + UNLINK
    const refreshRes = await admin.request("/api/configs/refresh-cache", { method: "POST" });
    expect(refreshRes.status).toBe(200);
    const refreshPayload = (await refreshRes.json()) as { clearedKeys: number };
    expect(refreshPayload.clearedKeys).toBeGreaterThanOrEqual(2);
    expect(await harness.redis.get(configCacheKey("sys.name"))).toBeNull();
    expect(await harness.redis.get(configCacheKey("biz.order.timeoutMinutes"))).toBeNull();

    // 6. Delete non-built-in config succeeds and clears cache
    await admin.request("/api/configs/by-key/biz.order.timeoutMinutes");
    expect(await harness.redis.get(configCacheKey("biz.order.timeoutMinutes"))).toBeTruthy();

    const deleteCustomRes = await admin.request(`/api/configs/${created.id}`, {
      method: "DELETE",
    });
    expect(deleteCustomRes.status).toBe(200);
    expect(await harness.redis.get(configCacheKey("biz.order.timeoutMinutes"))).toBeNull();
  });

  it("redacts undeclared JSON in System Config deletion and cache refresh Audit Logs", async () => {
    const created = await admin.json("/api/configs", "POST", {
      configKey: "review.audit.config",
      name: "Audit review config",
      configValue: "Example",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };

    for (const [method, path, action] of [
      ["DELETE", `/api/configs/${id}`, "system:config:delete"],
      ["POST", "/api/configs/refresh-cache", "system:config:refresh-cache"],
    ] as const) {
      const response = await admin.json(path, method, { opaque: "Undeclared request content" });
      expect(response.status).toBe(200);
      const [audit] = await harness.db
        .select({ payload: schema.sysAuditLogs.payload })
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.action, action))
        .orderBy(desc(schema.sysAuditLogs.id))
        .limit(1);
      expect(audit?.payload?.request).toEqual({ opaque: REDACTED_VALUE });
    }
  });

  it.each(Object.values(logRetentionDaysSettings))(
    "validates updates to $key, refreshes Redis, and records the Audit Log",
    async (setting) => {
      const { key, name, defaultValue } = setting;
      const create = await admin.json("/api/configs", "POST", {
        configKey: key,
        name,
        configValue: String(defaultValue),
      });
      expect(create.status).toBe(201);
      const config = (await create.json()) as { id: number };
      expect(config).toMatchObject({ isBuiltin: true, managedGroup: "retention" });
      const path = `/api/configs/${config.id}`;
      expect((await admin.request(path, { method: "DELETE" })).status).toBe(409);
      const readPath = `/api/configs/by-key/${key}`;
      const cacheKey = configCacheKey(key);
      const reader = createSettingsReader(createConfigValues(harness.db, harness.redis));

      const original = await admin.request(readPath);
      expect(original.status).toBe(200);
      expect(await original.json()).toMatchObject({ configValue: String(defaultValue) });
      expect(await harness.redis.get(cacheKey)).toBeTruthy();

      for (const invalidValue of ["never", "-1", "30d", "30.5", " 30", "3651"]) {
        const response = await admin.json(path, "PATCH", { configValue: invalidValue });
        expect(response.status).toBe(400);
        expect(errorResponseSchema.parse(await response.json()).code).toBe(
          ERROR_CODES.VALIDATION_ERROR,
        );
      }
      expect(await reader.resolve(setting)).toEqual({
        source: "config",
        value: defaultValue,
      });

      for (const days of [3_650, 0]) {
        const response = await admin.json(path, "PATCH", { configValue: String(days) });
        expect(response.status).toBe(200);
        expect(await harness.redis.get(cacheKey)).toBeNull();
        expect(await reader.resolve(setting)).toEqual({ source: "config", value: days });

        const lookup = await admin.request(readPath);
        expect(lookup.status).toBe(200);
        expect(await lookup.json()).toMatchObject({ configValue: String(days) });
        expect(await harness.redis.get(cacheKey)).toBeTruthy();
      }

      const audits = await harness.db
        .select({ payload: schema.sysAuditLogs.payload })
        .from(schema.sysAuditLogs)
        .where(
          and(
            eq(schema.sysAuditLogs.action, "system:config:update"),
            eq(schema.sysAuditLogs.path, path),
            eq(schema.sysAuditLogs.statusCode, 200),
          ),
        );
      expect(audits).toContainEqual({
        payload: expect.objectContaining({
          before: expect.objectContaining({ configKey: key, configValue: "3650" }),
          after: expect.objectContaining({ configKey: key, configValue: "0" }),
        }),
      });
    },
  );

  it("detects direct invalidation or deletion of a retention config with Redis still populated", async () => {
    const setting = logRetentionDaysSettings.audit;
    const { key } = setting;
    const cacheKey = configCacheKey(key);
    const reader = createSettingsReader(createConfigValues(harness.db, harness.redis));

    expect((await admin.request(`/api/configs/by-key/${key}`)).status).toBe(200);
    expect(await harness.redis.get(cacheKey)).toBeTruthy();

    await harness.db
      .update(schema.sysConfigs)
      .set({ configValue: "30d" })
      .where(eq(schema.sysConfigs.configKey, key));
    expect(await reader.resolve(setting)).toEqual({ source: "invalid" });

    await harness.db.delete(schema.sysConfigs).where(eq(schema.sysConfigs.configKey, key));
    expect(await harness.redis.get(cacheKey)).toBeTruthy();
    expect(await reader.resolve(setting)).toEqual({ source: "default", value: 180 });

    const customConfig = { name: "操作审计日志保留天数", configValue: "30d" };
    const invalidCreate = await admin.json("/api/configs", "POST", {
      ...customConfig,
      configKey: key,
    });
    expect(invalidCreate.status).toBe(400);
    expect(errorResponseSchema.parse(await invalidCreate.json()).code).toBe(
      ERROR_CODES.VALIDATION_ERROR,
    );

    const createCustom = await admin.json("/api/configs", "POST", {
      ...customConfig,
      configKey: "test.retentionDays",
    });
    expect(createCustom.status).toBe(201);
    const { id } = (await createCustom.json()) as { id: number };
    const invalidRename = await admin.json(`/api/configs/${id}`, "PATCH", { configKey: key });
    expect(invalidRename.status).toBe(409);

    const validCreate = await admin.json("/api/configs", "POST", {
      configKey: key,
      name: customConfig.name,
      isBuiltin: true,
      configValue: "180",
    });
    expect(validCreate.status).toBe(201);
    expect(await harness.redis.get(cacheKey)).toBeNull();
    expect(await reader.resolve(setting)).toEqual({ source: "config", value: 180 });
  });

  it("rejects malformed Export Job retention before replacing the configured value", async () => {
    const { key, name, defaultValue } = exportRetentionDaysSetting;
    const create = await admin.json("/api/configs", "POST", {
      configKey: key,
      name,
      configValue: String(defaultValue),
    });
    expect(create.status).toBe(201);
    const config = (await create.json()) as { id: number };
    const path = `/api/configs/${config.id}`;
    for (const configValue of ["30days", "0", "366", "30\n", "30.5"]) {
      expect((await admin.json(path, "PATCH", { configValue })).status).toBe(400);
    }
    expect((await admin.json(path, "PATCH", { configValue: "365" })).status).toBe(200);
    expect((await admin.json(path, "PATCH", { configValue: "1" })).status).toBe(200);
    const reader = createSettingsReader(createConfigValues(harness.db, harness.redis));
    expect(await reader.resolve(exportRetentionDaysSetting)).toEqual({
      source: "config",
      value: 1,
    });
    await harness.db
      .update(schema.sysConfigs)
      .set({ configValue: "30days" })
      .where(eq(schema.sysConfigs.id, config.id));
    expect(await reader.resolve(exportRetentionDaysSetting)).toEqual({
      source: "config",
      value: 1,
    });
    await harness.redis.del(configCacheKey(key));
    expect(await reader.resolve(exportRetentionDaysSetting)).toEqual({
      source: "default",
      value: 7,
    });
  });

  it("enforces system:config:* permissions across read and write endpoints", async () => {
    const createUserRes = await admin.json("/api/users", "POST", {
      username: "cfg_guest",
      name: "无参权用户",
      email: "cfg_guest@example.com",
      password: "Password123!",
      deptId: rootDeptId,
      roleIds: [],
    });
    expect(createUserRes.status).toBe(201);

    const guest = await harness.signIn("cfg_guest", "Password123!");

    expect((await guest.request("/api/configs")).status).toBe(403);
    expect((await guest.request("/api/configs/by-key/sys.name")).status).toBe(403);
    expect(
      (
        await guest.json("/api/configs", "POST", {
          configKey: "blocked.key",
          name: "被拒绝参数",
          configValue: "1",
        })
      ).status,
    ).toBe(403);
    expect((await guest.json("/api/configs/1", "PATCH", { configValue: "hacked" })).status).toBe(
      403,
    );
    expect((await guest.request("/api/configs/1", { method: "DELETE" })).status).toBe(403);
    expect((await guest.request("/api/configs/refresh-cache", { method: "POST" })).status).toBe(
      403,
    );
  });
});
