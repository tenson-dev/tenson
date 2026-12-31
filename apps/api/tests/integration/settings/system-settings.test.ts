import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS, REDACTED_VALUE } from "@tenson/shared";
import {
  defaultLocaleSetting,
  exportRetentionDaysSetting,
  logRetentionDaysSettings,
  passwordMinLengthSetting,
  publicSettingsDefaults,
  retentionSettings,
  siteNameSetting,
  systemSettings,
} from "@tenson/shared/settings";
import type * as settingsContracts from "@tenson/shared/settings";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { MailMessage } from "../../../src/lib/infra/mail";
import { CONFIG_PUBLIC_SETTINGS_CACHE_ID } from "../../../src/lib/redis/namespaces";
import { seedSystem } from "../../../src/lib/runtime/seed";
import { configCacheKey, createConfigValues } from "../../../src/modules/configs/values";
import { listSettingsResponseSchema } from "../../../src/modules/settings/schema";
import { spyOnCacheInvalidation } from "../../support/cache-invalidation";
import {
  createApiTestHarness,
  createTestSession,
  type ApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";
import { pauseDatabaseRead } from "../../support/pause-database-read";

const { privateSettingKey } = vi.hoisted(() => ({ privateSettingKey: "billing.connection" }));
const secretConfigKey = "smtp.password";
const publicPath = "/api/public/settings";
const groupPath = "/api/settings/general";
const resetPath = "/api/settings/general/reset";

vi.mock("@tenson/shared/settings", async (importOriginal) => {
  const [actual, { z }] = await Promise.all([
    importOriginal<typeof settingsContracts>(),
    import("zod"),
  ]);
  const connection = actual.defineSetting({
    key: privateSettingKey,
    group: "general",
    name: "Billing connection",
    labelKey: "settings.fields.billingConnection.label",
    descriptionKey: "settings.fields.billingConnection.description",
    type: "string",
    schema: z.string().min(6).max(35),
    defaultValue: "private-default",
    sensitive: true,
  });
  const systemSettings = actual.defineSettingsRegistry(
    actual.systemSettings.groups.map((group) =>
      group.id === "general" ? { ...group, settings: [...group.settings, connection] } : group,
    ),
  );
  const managedSettings = actual.defineSettingsRegistry([
    ...systemSettings.groups,
    ...actual.agentSettingsRegistry.groups,
  ]);
  return {
    ...actual,
    systemSettings,
    managedSettings,
    isSensitiveConfigKey: managedSettings.isSensitiveKey,
  };
});

function isSettingRead(command: unknown, parameters: unknown, key: string) {
  const sql = typeof command === "object" && command && "text" in command ? command.text : command;
  return (
    typeof sql === "string" &&
    sql.startsWith("select") &&
    sql.includes('"sys_configs"."config_key" = $1') &&
    Array.isArray(parameters) &&
    parameters[0] === key
  );
}

describe("System Setting management and runtime delivery", () => {
  const messages: MailMessage[] = [];
  let harness: ApiTestHarness;
  let admin: TestSession;
  let anonymous: TestSession;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          messages.push(message);
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
    admin = await harness.signIn("admin", "Admin123!");
    anonymous = createTestSession(harness.app);
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  async function readItem(key: string, owner = admin) {
    const response = await owner.request("/api/settings");
    expect(response.status).toBe(200);
    const list = listSettingsResponseSchema.parse(await response.json());
    return list.groups.flatMap(({ items }) => items).find((item) => item.key === key);
  }

  async function auditFor(action: string, status: number) {
    const logs = await harness.db
      .select({ payload: schema.sysAuditLogs.payload })
      .from(schema.sysAuditLogs)
      .where(
        and(eq(schema.sysAuditLogs.action, action), eq(schema.sysAuditLogs.statusCode, status)),
      );
    return logs.map(({ payload }) => payload);
  }

  it("publishes valid branding overrides and restores the default public branding", async () => {
    const path = "/api/settings/branding";
    const logo = "sys.branding.logoUrl";
    const color = "sys.branding.primaryColor";
    const radius = "sys.branding.radiusPreset";
    const invalid = await admin.json(path, "PATCH", {
      [logo]: "data:text/html,ignored",
      [color]: "blue",
    });
    expect(invalid.status).toBe(400);
    expect(await (await anonymous.request(publicPath)).json()).toEqual(publicSettingsDefaults);

    expect(
      (
        await admin.json(path, "PATCH", {
          [logo]: "/brand/team.png",
          [color]: "blue",
          [radius]: "rounded",
        })
      ).status,
    ).toBe(200);
    try {
      expect(await (await anonymous.request(publicPath)).json()).toEqual({
        ...publicSettingsDefaults,
        logoUrl: "/brand/team.png",
        primaryColor: "blue",
        radiusPreset: "rounded",
      });
    } finally {
      expect((await admin.json(`${path}/reset`, "POST", {})).status).toBe(200);
    }
    expect(await (await anonymous.request(publicPath)).json()).toEqual(publicSettingsDefaults);
  });

  it("starts with code defaults and persists only valid, explicit retention overrides", async () => {
    const path = "/api/settings/retention";
    const reset = "/api/settings/retention/reset";
    const { audit, login } = logRetentionDaysSettings;
    const exportDays = exportRetentionDaysSetting;
    const inbox = "sys.notification.retentionDays";
    const delivery = "sys.notification.deliveryRetentionDays";
    const overrides = () =>
      harness.db
        .select({ key: schema.sysConfigs.configKey, value: schema.sysConfigs.configValue })
        .from(schema.sysConfigs)
        .where(
          inArray(
            schema.sysConfigs.configKey,
            retentionSettings.settings.map(({ key }) => key),
          ),
        );

    const initial = await admin.request("/api/settings");
    expect(initial.status).toBe(200);
    const allSettings = listSettingsResponseSchema.parse(await initial.json());
    expect(allSettings.groups.map(({ id }) => id)).not.toContain("agent");
    const items = allSettings.groups.flatMap(({ items }) => items);
    expect(items).toEqual(
      systemSettings.groups.flatMap(({ settings }) =>
        settings.map(({ key }) =>
          expect.objectContaining({ key, source: "default", configured: false }),
        ),
      ),
    );
    expect(items.find(({ key }) => key === inbox)).toMatchObject({ source: "default", value: 90 });
    expect(items.find(({ key }) => key === delivery)).toMatchObject({
      source: "default",
      value: 30,
    });
    expect(await overrides()).toEqual([]);

    const invalid = await admin.json(path, "PATCH", { [audit.key]: 0, [exportDays.key]: 366 });
    expect(invalid.status).toBe(400);
    expect(await overrides()).toEqual([]);

    const saved = await admin.json(path, "PATCH", {
      [audit.key]: 0,
      [exportDays.key]: 14,
      [inbox]: 0,
      [delivery]: 3_650,
    });
    expect(saved.status).toBe(200);
    expect(await readItem(inbox)).toMatchObject({ source: "config", value: 0 });
    expect(await readItem(delivery)).toMatchObject({ source: "config", value: 3_650 });
    expect(await overrides()).toEqual(
      expect.arrayContaining([
        { key: audit.key, value: "0" },
        { key: exportDays.key, value: "14" },
        { key: inbox, value: "0" },
        { key: delivery, value: "3650" },
      ]),
    );
    expect(await (await anonymous.request(publicPath)).json()).toEqual(publicSettingsDefaults);

    const corruptAudit = () =>
      harness.db
        .update(schema.sysConfigs)
        .set({ configValue: "never" })
        .where(eq(schema.sysConfigs.configKey, audit.key));

    await corruptAudit();
    expect(await readItem(audit.key)).toMatchObject({
      source: "invalid",
      value: null,
      invalidRawValue: "never",
      defaultValue: audit.defaultValue,
    });
    const siblingSave = await admin.json(path, "PATCH", { [login.key]: 45 });
    expect(siblingSave.status).toBe(200);
    expect(await readItem(audit.key)).toMatchObject({ source: "invalid" });
    expect(await readItem(login.key)).toMatchObject({ source: "config", value: 45 });

    const repaired = await admin.json(path, "PATCH", { [audit.key]: 300 });
    expect(repaired.status).toBe(200);
    expect(await readItem(audit.key)).toMatchObject({ source: "config", value: 300 });

    await corruptAudit();
    const singleReset = await admin.json(reset, "POST", { keys: [audit.key] });
    expect(singleReset.status).toBe(200);
    expect(await readItem(audit.key)).toMatchObject({
      source: "default",
      value: audit.defaultValue,
    });
    expect(await readItem(login.key)).toMatchObject({ source: "config", value: 45 });

    const groupReset = await admin.json(reset, "POST");
    expect(groupReset.status).toBe(200);
    const restored = await groupReset.json();
    expect(restored).toMatchObject({
      items: retentionSettings.settings.map(({ key, defaultValue }) => ({
        key,
        source: "default",
        value: defaultValue,
      })),
    });
    await seedSystem({ db: harness.db });
    expect(await overrides()).toEqual([]);
  });

  it("keeps defaults in code, protects an absent managed key, and updates public branding and mail", async () => {
    const key = siteNameSetting.key;
    expect(
      await harness.db.select().from(schema.sysConfigs).where(eq(schema.sysConfigs.configKey, key)),
    ).toEqual([]);
    await seedSystem({ db: harness.db });
    expect(await readItem(key)).toMatchObject({
      source: "default",
      value: siteNameSetting.defaultValue,
      defaultValue: siteNameSetting.defaultValue,
      updatedAt: null,
      configured: false,
    });
    expect(await (await anonymous.request(publicPath)).json()).toEqual(publicSettingsDefaults);
    expect((await anonymous.request("/api/settings")).status).toBe(401);

    const customResponse = await admin.json("/api/configs", "POST", {
      configKey: "business.sample",
      name: "Sample",
      configValue: "custom",
    });
    const custom = (await customResponse.json()) as { id: number };
    expect(customResponse.status).toBe(201);
    expect(
      (await admin.json(`/api/configs/${custom.id}`, "PATCH", { configKey: key })).status,
    ).toBe(409);

    expect(
      (
        await admin.json("/api/configs", "POST", {
          configKey: key,
          name: "Site name",
          configValue: "  ",
          isBuiltin: false,
        })
      ).status,
    ).toBe(400);
    expect(await readItem(key)).toMatchObject({ source: "default" });

    const updated = await admin.json(groupPath, "PATCH", { [key]: "  Atlas & Co  " });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      id: "general",
      items: expect.arrayContaining([
        expect.objectContaining({ key, source: "config", value: "Atlas & Co" }),
      ]),
    });
    expect(await (await anonymous.request(publicPath)).json()).toEqual({
      ...publicSettingsDefaults,
      siteName: "Atlas & Co",
    });
    expect(await readItem(key)).toMatchObject({
      updatedByName: expect.any(String),
      configured: true,
    });
    const [row] = await harness.db
      .select()
      .from(schema.sysConfigs)
      .where(eq(schema.sysConfigs.configKey, key));
    expect(row).toMatchObject({ configValue: "Atlas & Co", isBuiltin: true });

    expect(await auditFor("system:setting:update", 200)).toContainEqual(
      expect.objectContaining({ before: { [key]: null }, after: { [key]: "Atlas & Co" } }),
    );

    for (const [locale, subject] of [
      ["zh-CN", "Atlas & Co 密码重置"],
      ["en-US", "Reset your Atlas & Co password"],
      ["ja-JP", "Atlas & Co のパスワード再設定"],
    ] as const) {
      const response = await anonymous.json(
        "/api/auth/forgot-password",
        "POST",
        {
          email: "admin@example.com",
        },
        { "accept-language": locale },
      );
      expect(response.status).toBe(200);
      await waitForCondition(() => messages.some((message) => message.subject === subject));
    }
  });

  it("grants System Setting Permissions independently of raw System Config Permissions", async () => {
    const createRole = await admin.json("/api/roles", "POST", {
      code: "settings_operator",
      name: "Settings operator",
      permissionCodes: [PERMISSIONS.SYSTEM_SETTING_READ, PERMISSIONS.SYSTEM_SETTING_UPDATE],
      dataScope: DATA_SCOPES.SELF,
    });
    expect(createRole.status).toBe(201);
    const role = (await createRole.json()) as { id: number };
    const password = "Password123!";
    const user = await harness.createUser({
      username: "settings_operator",
      name: "Settings operator",
      email: "settings-operator@example.com",
      password,
    });
    await harness.db.insert(schema.sysUserRoles).values({ userId: user.id, roleId: role.id });
    const operator = await harness.signIn("settings_operator", password);
    expect((await operator.request("/api/configs")).status).toBe(403);
    expect((await operator.request("/api/settings")).status).toBe(200);
    expect(
      (await operator.json(groupPath, "PATCH", { [siteNameSetting.key]: "Operator site" })).status,
    ).toBe(200);
    expect((await operator.json(resetPath, "POST", { keys: [siteNameSetting.key] })).status).toBe(
      200,
    );
    expect((await anonymous.request(resetPath, { method: "POST" })).status).toBe(401);
  });

  it("keeps invalid fields local, applies partial patches atomically, and redacts managed secrets", async () => {
    const siteKey = siteNameSetting.key;
    await harness.db.insert(schema.sysConfigs).values({
      configKey: privateSettingKey,
      configValue: "bad!",
      isBuiltin: true,
      name: "Billing connection",
    });
    await harness.db
      .insert(schema.sysConfigs)
      .values({ configKey: siteKey, configValue: " ", name: "Site name", isBuiltin: true })
      .onConflictDoUpdate({ target: schema.sysConfigs.configKey, set: { configValue: " " } });

    expect(await readItem(siteKey)).toMatchObject({
      source: "invalid",
      value: null,
      invalidRawValue: " ",
    });
    expect(await readItem(privateSettingKey)).toMatchObject({
      source: "invalid",
      value: null,
      defaultValue: null,
      configured: true,
      sensitive: true,
    });
    expect(await readItem(privateSettingKey)).not.toHaveProperty("invalidRawValue");
    const invalidPatch = await admin.json(groupPath, "PATCH", {
      [siteKey]: "Would change",
      [privateSettingKey]: "x",
    });
    expect(invalidPatch.status).toBe(400);
    const validation = await invalidPatch.json();
    expect(validation).toMatchObject({
      details: [expect.objectContaining({ path: [privateSettingKey] })],
    });
    expect(await readItem(siteKey)).toMatchObject({ source: "invalid" });

    const repair = await admin.json(groupPath, "PATCH", { [siteKey]: "Repaired" });
    expect(repair.status).toBe(200);
    expect(await readItem(siteKey)).toMatchObject({ source: "config", value: "Repaired" });
    expect(await readItem(privateSettingKey)).toMatchObject({ source: "invalid" });

    const sensitiveValue = "hidden-connection-01";
    const save = await admin.json(groupPath, "PATCH", { [privateSettingKey]: sensitiveValue });
    expect(save.status).toBe(200);
    expect(await save.text()).not.toContain(sensitiveValue);
    expect(await readItem(privateSettingKey)).toMatchObject({ source: "config", value: null });
    expect(await auditFor("system:setting:update", 200)).toContainEqual(
      expect.objectContaining({
        request: { [privateSettingKey]: REDACTED_VALUE },
        before: { [privateSettingKey]: REDACTED_VALUE },
        after: { [privateSettingKey]: REDACTED_VALUE },
      }),
    );
    expect(await auditFor("system:setting:update", 400)).toContainEqual(
      expect.objectContaining({
        request: { [siteKey]: "Would change", [privateSettingKey]: REDACTED_VALUE },
      }),
    );

    const secret = "arbitrary-smtp-secret";
    const customSecret = await admin.json("/api/configs", "POST", {
      configKey: secretConfigKey,
      name: "SMTP",
      configValue: secret,
    });
    expect(customSecret.status).toBe(201);
    const custom = (await customSecret.json()) as { id: number; configValue: string };
    expect(custom.configValue).toBe(REDACTED_VALUE);
    const unsafeRename = await admin.json(`/api/configs/${custom.id}`, "PATCH", {
      configKey: "smtp.connection",
    });
    expect(unsafeRename.status).toBe(409);

    for (const [value, expectedStatus] of [
      ["tmp", 400],
      ["duplicate-sensitive-value", 409],
    ] as const) {
      const failed = await admin.json("/api/configs", "POST", {
        configKey: privateSettingKey,
        name: "Billing",
        configValue: value,
      });
      expect(failed.status).toBe(expectedStatus);
      expect(await auditFor("system:config:create", expectedStatus)).toContainEqual(
        expect.objectContaining({
          request: expect.objectContaining({
            configKey: privateSettingKey,
            configValue: REDACTED_VALUE,
          }),
        }),
      );
    }

    const values = createConfigValues(harness.db, harness.redis);
    for (const [key, raw] of [
      [privateSettingKey, sensitiveValue],
      [secretConfigKey, secret],
    ] as const) {
      expect(await values.getByKey(key)).toMatchObject({ configValue: raw });
      const byKey = await admin.request(`/api/configs/by-key/${key}`);
      expect(byKey.status).toBe(200);
      expect(await byKey.json()).toMatchObject({ configValue: REDACTED_VALUE, isSensitive: true });
      const list = await admin.request(`/api/configs?keyword=${key}`);
      expect(await list.json()).toMatchObject({
        items: [expect.objectContaining({ configValue: REDACTED_VALUE, isSensitive: true })],
      });
      const monitor = await admin.request(
        `/api/monitor/cache/value?key=${encodeURIComponent(configCacheKey(key))}`,
      );
      expect(monitor.status).toBe(200);
      expect(await monitor.json()).toMatchObject({ redacted: true, preview: REDACTED_VALUE });
    }

    const customPath = `/api/configs/${custom.id}`;
    expect(
      (await admin.json(customPath, "PATCH", { name: "Updated custom parameter" })).status,
    ).toBe(200);
    expect(await values.getByKey(secretConfigKey)).toMatchObject({ configValue: secret });
    expect((await admin.json(customPath, "PATCH", { configValue: "" })).status).toBe(200);
    expect(await values.getByKey(secretConfigKey)).toMatchObject({ configValue: "" });

    const sensitiveRow = await harness.db.query.sysConfigs.findFirst({
      where: eq(schema.sysConfigs.configKey, privateSettingKey),
    });
    expect(sensitiveRow).toBeDefined();
    const configPath = `/api/configs/${sensitiveRow?.id}`;
    const update = await admin.json(configPath, "PATCH", { configValue: "rotation-new-secret" });
    expect(update.status).toBe(200);
    expect(await update.json()).toMatchObject({ configValue: REDACTED_VALUE, isSensitive: true });
    const invalid = await admin.json(configPath, "PATCH", { configValue: "no" });
    expect(invalid.status).toBe(400);
    const conflict = await admin.json(configPath, "PATCH", {
      isBuiltin: false,
      configValue: "conflict-secret",
    });
    expect(conflict.status).toBe(409);
    for (const status of [200, 400, 409]) {
      expect(await auditFor("system:config:update", status)).toContainEqual(
        expect.objectContaining({
          request: expect.objectContaining({ configValue: REDACTED_VALUE }),
        }),
      );
    }
    expect(await (await anonymous.request(publicPath)).json()).toEqual({
      ...publicSettingsDefaults,
      siteName: "Repaired",
    });
  });

  it("records the actual predecessor when two first saves race on an absent override", async () => {
    const key = siteNameSetting.key;
    await harness.db.delete(schema.sysConfigs).where(eq(schema.sysConfigs.configKey, key));
    const names = ["First concurrent save", "Second concurrent save"];
    const results = await Promise.all(
      names.map((name) => admin.json(groupPath, "PATCH", { [key]: name })),
    );
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    const writes = (await auditFor("system:setting:update", 200)).filter((log) =>
      names.some((name) => (log?.after as Record<string, unknown> | undefined)?.[key] === name),
    );
    expect(writes).toHaveLength(2);
    const first = writes.find(
      (log) =>
        log?.before && typeof log.before === "object" && Reflect.get(log.before, key) === null,
    );
    expect(first).toBeDefined();
    const second = writes.find((log) => log !== first);
    expect(second?.before).toEqual(first?.after);
  });

  it.each(["read failure", "read timeout"] as const)(
    "keeps authenticated bootstrap available during a regional setting %s",
    async (kind) => {
      expect((await admin.request("/api/configs/refresh-cache", { method: "POST" })).status).toBe(
        200,
      );
      const finish = Promise.withResolvers<void>();
      const query = harness.pool.query.bind(harness.pool) as (...args: unknown[]) => unknown;
      let attempted = false;
      const mock = vi.spyOn(harness.pool, "query").mockImplementation((...args: unknown[]) => {
        const [command, parameters] = args;
        if (!isSettingRead(command, parameters, defaultLocaleSetting.key)) return query(...args);

        attempted = true;
        const error = new Error("Simulated System Setting read outage");
        return kind === "read failure"
          ? Promise.reject(error)
          : finish.promise.then(() => {
              throw error;
            });
      });
      try {
        const bootstrap = await admin.request("/api/me");
        expect(attempted).toBe(true);
        expect(bootstrap.status).toBe(200);
        expect(bootstrap.headers.get("Content-Language")).toBe(
          publicSettingsDefaults.defaultLocale,
        );
        const preferred = await admin.request("/api/me", {
          headers: { "Accept-Language": "ja-JP" },
        });
        expect(preferred.status).toBe(200);
        expect(preferred.headers.get("Content-Language")).toBe("ja-JP");
        if (kind !== "read failure") return;
        expect((await anonymous.request(publicPath)).status).toBe(500);
      } finally {
        mock.mockRestore();
        finish.resolve();
      }
    },
  );

  it("finishes invalidating a committed managed System Config when create is retried", async () => {
    const key = siteNameSetting.key;
    const configPath = `/api/configs/by-key/${key}`;
    const proposed = { configKey: key, name: "Site name", configValue: "Raw create retry" };
    expect((await admin.json(resetPath, "POST", { keys: [key] })).status).toBe(200);
    expect((await admin.request(configPath)).status).toBe(404);
    expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
      siteName: publicSettingsDefaults.siteName,
    });

    const invalidation = spyOnCacheInvalidation(harness.redis).mockRejectedValueOnce(
      new Error("Simulated post-commit Redis outage"),
    );
    try {
      expect((await admin.json("/api/configs", "POST", proposed)).status).toBe(500);
      expect(await readItem(key)).toMatchObject({ value: proposed.configValue });
      expect((await admin.json("/api/configs", "POST", proposed)).status).toBe(409);
      expect(await (await admin.request(configPath)).json()).toMatchObject({
        configValue: proposed.configValue,
      });
      expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
        siteName: proposed.configValue,
      });
      const matchingAudit = (await auditFor("system:config:create", 201)).filter(
        (payload) =>
          payload?.after &&
          typeof payload.after === "object" &&
          Reflect.get(payload.after, "configValue") === proposed.configValue,
      );
      expect(matchingAudit).toHaveLength(1);
    } finally {
      invalidation.mockRestore();
      await admin.json(resetPath, "POST", { keys: [key] });
    }
  });

  it.each(["retry", "concurrent save"] as const)(
    "invalidates a committed setting on a %s with the same submitted value",
    async (kind) => {
      const key = siteNameSetting.key;
      const configPath = `/api/configs/by-key/${key}`;
      const oldName = "Previously cached";
      const newName = `Committed before ${kind}`;
      expect((await admin.json(groupPath, "PATCH", { [key]: oldName })).status).toBe(200);
      expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
        siteName: oldName,
      });
      expect(await (await admin.request(configPath)).json()).toMatchObject({
        configValue: oldName,
      });

      const started = Promise.withResolvers<void>();
      const fail = Promise.withResolvers<void>();
      const invalidation = spyOnCacheInvalidation(harness.redis).mockImplementationOnce(
        async () => {
          started.resolve();
          await fail.promise;
          throw new Error("Simulated post-commit Redis outage");
        },
      );
      const save = admin.json(groupPath, "PATCH", { [key]: newName });
      try {
        await Promise.race([started.promise, save]);
        expect(invalidation).toHaveBeenCalledTimes(1);
        expect(await readItem(key)).toMatchObject({ value: newName });
        if (kind === "retry") {
          fail.resolve();
          await save;
        }

        expect((await admin.json(groupPath, "PATCH", { [key]: newName })).status).toBe(200);
        expect(await (await admin.request(configPath)).json()).toMatchObject({
          configValue: newName,
        });
        expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
          siteName: newName,
        });
      } finally {
        fail.resolve();
        await save;
        invalidation.mockRestore();
      }
      expect((await save).status).toBe(500);
      const writes = (await auditFor("system:setting:update", 200)).filter(
        (log) =>
          log?.after && typeof log.after === "object" && Reflect.get(log.after, key) === newName,
      );
      expect(writes).toHaveLength(1);
    },
  );

  it.each(["save", "refresh"] as const)(
    "does not refill an old per-key or public value after %s",
    async (kind) => {
      const key = siteNameSetting.key;
      expect((await admin.json(groupPath, "PATCH", { [key]: "Before invalidation" })).status).toBe(
        200,
      );
      const paused = pauseDatabaseRead(harness.pool, "Before invalidation");
      const reading = anonymous.request(publicPath);
      const after = kind === "save" ? "Saved while reading" : "Edited before refresh";
      try {
        await paused.waitForRead(reading);
        let response: Response;
        if (kind === "save") {
          response = await admin.json(groupPath, "PATCH", { [key]: after });
        } else {
          await harness.db
            .update(schema.sysConfigs)
            .set({ configValue: after })
            .where(eq(schema.sysConfigs.configKey, key));
          response = await admin.request("/api/configs/refresh-cache", { method: "POST" });
        }
        expect(response.status).toBe(200);
      } finally {
        paused.release();
        expect(await (await reading).json()).toMatchObject({ siteName: "Before invalidation" });
      }
      expect(
        await harness.redis.mget(
          configCacheKey(key),
          configCacheKey(CONFIG_PUBLIC_SETTINGS_CACHE_ID),
        ),
      ).toEqual([null, null]);
      expect(await (await anonymous.request(publicPath)).json()).toMatchObject({ siteName: after });
    },
  );

  it("restores selected defaults without changing siblings and invalidates both caches", async () => {
    const key = siteNameSetting.key;
    const overrides = { [key]: "Temporary site", [privateSettingKey]: "temporary-connection" };
    expect((await admin.json(groupPath, "PATCH", overrides)).status).toBe(200);
    expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
      siteName: overrides[key],
    });
    const configPath = `/api/configs/by-key/${key}`;
    expect(await (await admin.request(configPath)).json()).toMatchObject({
      configValue: overrides[key],
      managedGroup: "general",
    });
    expect(await (await admin.request("/api/configs?pageSize=100")).json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          configKey: privateSettingKey,
          managedGroup: "general",
          isSensitive: true,
          configValue: REDACTED_VALUE,
        }),
      ]),
    });

    const reset = await admin.json(resetPath, "POST", { keys: [key] });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toMatchObject({
      id: "general",
      items: expect.arrayContaining([
        expect.objectContaining({
          key,
          source: "default",
          value: siteNameSetting.defaultValue,
          configured: false,
        }),
        expect.objectContaining({ key: privateSettingKey, source: "config", configured: true }),
      ]),
    });
    expect(await (await anonymous.request(publicPath)).json()).toEqual(publicSettingsDefaults);
    expect((await admin.request(configPath)).status).toBe(404);
    expect(await auditFor("system:setting:reset", 200)).toContainEqual(
      expect.objectContaining({
        before: { [key]: overrides[key] },
        after: { [key]: null },
      }),
    );

    await seedSystem({ db: harness.db });
    expect(await readItem(key)).toMatchObject({ source: "default", configured: false });
    expect(await readItem(privateSettingKey)).toMatchObject({ source: "config" });
  });

  it("rejects an invalid target atomically and restores invalid and sensitive overrides together", async () => {
    const key = siteNameSetting.key;
    const secret = "connection-before-reset";
    const invalidName = "   ";
    expect(
      (await admin.json(groupPath, "PATCH", { [key]: "Valid site", [privateSettingKey]: secret }))
        .status,
    ).toBe(200);
    await harness.db
      .update(schema.sysConfigs)
      .set({ configValue: invalidName })
      .where(eq(schema.sysConfigs.configKey, key));

    const rejected = await admin.json(resetPath, "POST", { keys: [key, secret] });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [expect.objectContaining({ path: ["keys", 1] })],
    });
    expect(await readItem(key)).toMatchObject({ source: "invalid" });
    expect(await readItem(privateSettingKey)).toMatchObject({ source: "config" });
    const failedAudits = await auditFor("system:setting:reset", 400);
    expect(failedAudits).toContainEqual(
      expect.objectContaining({ request: { keys: REDACTED_VALUE } }),
    );
    expect(JSON.stringify(failedAudits)).not.toContain(secret);

    const priorSuccesses = await auditFor("system:setting:reset", 200);
    const reset = await admin.request(resetPath, { method: "POST" });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toMatchObject({
      id: "general",
      items: expect.arrayContaining([
        expect.objectContaining({ key, source: "default" }),
        expect.objectContaining({ key: privateSettingKey, source: "default", value: null }),
      ]),
    });
    expect(
      await harness.db
        .select()
        .from(schema.sysConfigs)
        .where(inArray(schema.sysConfigs.configKey, [key, privateSettingKey])),
    ).toEqual([]);
    const successes = await auditFor("system:setting:reset", 200);
    expect(successes).toHaveLength(priorSuccesses.length + 1);
    expect(successes).toContainEqual(
      expect.objectContaining({
        before: { [key]: invalidName, [privateSettingKey]: REDACTED_VALUE },
        after: { [key]: null, [privateSettingKey]: null },
      }),
    );
    expect(JSON.stringify(successes)).not.toContain(secret);
  });

  it("fences already populated public values after explicit refresh", async () => {
    const key = siteNameSetting.key;
    const path = "/api/configs/refresh-cache";
    await admin.json(groupPath, "PATCH", { [key]: "Cached site" });
    expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
      siteName: "Cached site",
    });
    await harness.db
      .update(schema.sysConfigs)
      .set({ configValue: "Changed from SQL" })
      .where(inArray(schema.sysConfigs.configKey, [key]));
    expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
      siteName: "Cached site",
    });
    expect((await admin.request(path, { method: "POST" })).status).toBe(200);
    expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
      siteName: "Changed from SQL",
    });
  });
  it("applies a saved password minimum to every credential write while allowing existing Users to sign in", async () => {
    const { key, defaultValue } = passwordMinLengthSetting;
    const settingPath = "/api/settings/security";
    const deptId = harness.seeded!.rootDepartment.id;
    const oldPassword = "Prior123!";
    const email = "password_policy@example.com";
    const username = "password_policy";
    const body = { username, email, name: "Password policy User", deptId };

    expect(await readItem(key)).toMatchObject({ source: "default", value: defaultValue });
    await seedSystem({ db: harness.db });
    expect(await readItem(key)).toMatchObject({ source: "default", value: defaultValue });
    expect(
      await harness.db.select().from(schema.sysConfigs).where(eq(schema.sysConfigs.configKey, key)),
    ).toEqual([]);
    expect(
      (await admin.json("/api/users", "POST", { ...body, password: oldPassword })).status,
    ).toBe(201);

    expect((await admin.json(settingPath, "PATCH", { [key]: 12 })).status).toBe(200);
    const paused = pauseDatabaseRead(harness.pool, key);
    const pending = anonymous.request(publicPath);
    const min = 20;
    try {
      await paused.waitForRead(pending);
      expect((await admin.json(settingPath, "PATCH", { [key]: min })).status).toBe(200);
    } finally {
      paused.release();
      expect(await (await pending).json()).toMatchObject({ passwordMinLength: 12 });
    }
    expect(
      await harness.redis.mget(
        configCacheKey(key),
        configCacheKey(CONFIG_PUBLIC_SETTINGS_CACHE_ID),
      ),
    ).toEqual([null, null]);
    expect(await readItem(key)).toMatchObject({ source: "config", value: min });

    const current = await harness.signIn(username, oldPassword);
    expect((await current.request("/api/me")).status).toBe(200);
    const nextUser = {
      ...body,
      username: "password_policy_next",
      email: "password_policy_next@example.com",
    };

    const creation = await admin.json(
      "/api/users",
      "POST",
      { ...nextUser, password: "a1" },
      {
        "accept-language": "en-US",
      },
    );
    expect(creation.status).toBe(400);
    expect(await creation.json()).toMatchObject({
      message: "The initial password must contain at least 20 characters.",
      messageKey: "validation.passwordInitialMin",
      messageParams: { min },
    });

    const validCreation = await admin.json("/api/users", "POST", {
      ...nextUser,
      password: "s".repeat(min),
    });
    expect(validCreation.status).toBe(201);
    const { id } = (await validCreation.json()) as { id: string };
    const adminResetPath = `/api/users/${id}/reset-password`;
    const adminReset = await admin.json(
      adminResetPath,
      "POST",
      { newPassword: oldPassword },
      {
        "accept-language": "ja-JP",
      },
    );
    expect(adminReset.status).toBe(400);
    expect(await adminReset.json()).toMatchObject({
      message: "新しいパスワードは 20 文字以上で入力してください。",
      messageKey: "validation.passwordNewMin",
      messageParams: { min },
    });
    expect(
      (await admin.json(adminResetPath, "POST", { newPassword: "1".repeat(min) })).status,
    ).toBe(200);

    const changePath = "/api/me/password";
    const change = await current.json(
      changePath,
      "POST",
      { currentPassword: oldPassword, newPassword: "new1" },
      {
        "accept-language": "zh-CN",
      },
    );
    expect(change.status).toBe(400);
    expect(await change.json()).toMatchObject({
      message: "新密码至少需要 20 个字符",
      messageKey: "validation.passwordMin",
      messageParams: { min },
    });
    const missingDigit = await current.json(changePath, "POST", {
      currentPassword: oldPassword,
      newPassword: "x".repeat(min),
    });
    expect(missingDigit.status).toBe(400);
    expect(await missingDigit.json()).toMatchObject({ messageKey: "validation.passwordNumber" });
    const changed = await current.json(changePath, "POST", {
      currentPassword: oldPassword,
      newPassword: "A1".repeat(min / 2),
    });
    expect(changed.status).toBe(200);

    expect((await anonymous.json("/api/auth/forgot-password", "POST", { email })).status).toBe(200);
    const mailForUser = () => messages.find((message) => message.to.includes(email));
    await waitForCondition(() => mailForUser() !== undefined);
    const link = mailForUser()!.text.match(/https?:\/\/\S+/u)?.[0];
    expect(link).toBeTruthy();
    const token = new URLSearchParams(new URL(link!).hash.slice(1)).get("token");
    expect(token).toBeTruthy();

    const resetPath = "/api/auth/reset-password";
    const reset = await anonymous.json(resetPath, "POST", { token, newPassword: oldPassword });
    expect(reset.status).toBe(400);
    expect(await reset.json()).toMatchObject({
      messageKey: "validation.passwordMin",
      messageParams: { min },
    });
    const missingLetter = await anonymous.json(resetPath, "POST", {
      token,
      newPassword: "2".repeat(min),
    });
    expect(missingLetter.status).toBe(400);
    expect(await missingLetter.json()).toMatchObject({ messageKey: "validation.passwordLetter" });
    const recovered = "B2".repeat(min / 2);
    expect(
      (await anonymous.json(resetPath, "POST", { token, newPassword: recovered })).status,
    ).toBe(200);
    expect((await (await harness.signIn(username, recovered)).request("/api/me")).status).toBe(200);
    expect(await (await anonymous.request(publicPath)).json()).toMatchObject({
      passwordMinLength: min,
    });
  });
});
