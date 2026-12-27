import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { allowSessionModelOverrideSetting, siteNameSetting } from "@tenson/shared/settings";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { configCacheKey } from "../../../src/modules/configs/values";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../../support/harness";

const path = "/api/agents/settings";
const scenesPath = path + "/scenes";
const group = path + "/agent";
const reset = group + "/reset";
const { key } = allowSessionModelOverrideSetting;
const patch = { [key]: false };

async function expectBlocked(session: TestSession) {
  expect((await session.request(path)).status).toBe(403);
  expect((await session.request(scenesPath)).status).toBe(403);
  expect((await session.request(path + "/knowledge-runtime")).status).toBe(403);
  expect((await session.json(scenesPath, "PUT", {})).status).toBe(403);
  expect((await session.json(group, "PATCH", patch)).status).toBe(403);
  expect((await session.json(reset, "POST", {})).status).toBe(403);
}

describe("Agent Settings", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
    admin = await harness.signIn("admin", "Admin123!");
  });
  afterAll(async () => harness?.dispose());

  async function operator(username: string, permissionCodes: PermissionCode[]) {
    const role = await admin.json("/api/roles", "POST", {
      code: username,
      name: username,
      permissionCodes,
      dataScope: DATA_SCOPES.SELF,
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const password = "Password123!";
    const { id } = await harness.createUser({
      username,
      name: username,
      email: username + "@example.com",
      password,
    });
    await harness.db.insert(schema.sysUserRoles).values({ userId: id, roleId });
    return { id, session: await harness.signIn(username, password) };
  }

  async function expectPolicy(enabled: boolean) {
    const res = await admin.request("/api/agents/copilot/capabilities");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ allowSessionModelOverride: enabled });
  }

  it("separates System Setting and Agent Setting Permissions and blocks Impersonation", async () => {
    const system = await operator("system_writer", [
      PERMISSIONS.SYSTEM_SETTING_READ,
      PERMISSIONS.SYSTEM_SETTING_UPDATE,
    ]);
    await expectBlocked(system.session);
    expect((await system.session.json("/api/settings/agent", "PATCH", patch)).status).toBe(404);
    expect((await system.session.json("/api/settings/agent/reset", "POST", {})).status).toBe(404);
    const reader = await operator("agent_reader", [PERMISSIONS.AGENT_SETTING_READ]);
    expect((await reader.session.request(path)).status).toBe(200);
    expect(await (await reader.session.request(path + "/knowledge-runtime")).json()).toEqual({
      ftsEngine: "builtin",
      ftsConfig: null,
      parserConfigured: false,
      parserMode: "fallback",
    });
    expect((await reader.session.request("/api/settings")).status).toBe(403);
    expect((await reader.session.json(group, "PATCH", patch)).status).toBe(403);
    expect((await reader.session.json(reset, "POST", {})).status).toBe(403);
    const writer = await operator("agent_writer", [
      PERMISSIONS.AGENT_SETTING_READ,
      PERMISSIONS.AGENT_SETTING_UPDATE,
    ]);
    const acting = await harness.signIn("admin", "Admin123!");
    expect(
      acting.applyResponse(await acting.json(`/api/users/${writer.id}/impersonate`, "POST")).status,
    ).toBe(200);
    await expectBlocked(acting);
  });

  it("assigns models with only Agent Setting Permissions and exposes only eligible choices", async () => {
    const model = { name: "o3", displayName: "Chat", type: "llm", enabled: true };
    const created = await admin.json("/api/agents/models", "POST", {
      ...model,
      connection: {
        name: "Operations",
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "scene-secret",
        accountId: "",
        gatewayId: "",
      },
    });
    expect(created.status).toBe(201);
    const { id, connectionId } = (await created.json()) as typeof schema.agentModels.$inferSelect;
    const rerankId = crypto.randomUUID();
    await harness.db.insert(schema.agentModels).values([
      { ...model, id: crypto.randomUUID(), connectionId, name: "o1", type: "llm", enabled: false },
      { ...model, id: rerankId, connectionId, name: "ranking", type: "rerank" },
    ]);

    const writer = await operator("scene_writer", [
      PERMISSIONS.AGENT_SETTING_READ,
      PERMISSIONS.AGENT_SETTING_UPDATE,
    ]);
    expect((await writer.session.request("/api/agents/models")).status).toBe(403);
    const initial = await writer.session.request(scenesPath);
    expect(initial.status).toBe(200);
    const levels = ["low", "medium", "high"];
    const choices = {
      models: [
        {
          id,
          name: "o3",
          displayName: "Chat",
          type: "llm",
          api: "responses",
          connectionName: "Operations",
          provider: "openai",
        },
        {
          id: rerankId,
          name: "ranking",
          displayName: "Chat",
          type: "rerank",
          api: null,
          connectionName: "Operations",
          provider: "openai",
        },
      ],
      reasoningEfforts: { [id]: { responses: levels, "chat-completions": levels, debug: levels } },
    };
    expect(await initial.json()).toEqual({ ...choices, scenes: null });
    const scenes = {
      chat: { modelId: id, api: "responses", reasoningEffort: "low" },
      memory: null,
      knowledge: null,
      evaluation: null,
      attachmentTranscriptionModelId: null,
    };
    expect((await writer.session.json(scenesPath, "PUT", scenes)).status).toBe(200);
    const reader = await operator("scene_reader", [PERMISSIONS.AGENT_SETTING_READ]);
    const read = await reader.session.request(scenesPath);
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ ...choices, scenes });
    expect((await reader.session.json(scenesPath, "PUT", scenes)).status).toBe(403);
    const modelWriter = await operator("model_writer", [PERMISSIONS.AGENT_MODEL_UPDATE]);
    expect((await modelWriter.session.request(scenesPath)).status).toBe(403);
    expect((await modelWriter.session.json(scenesPath, "PUT", scenes)).status).toBe(403);
    expect((await admin.json("/api/agents/models/scenes", "PUT", scenes)).status).toBe(404);
  });

  it("validates the group, audits writes and immediately applies saved and reset policy to Copilot", async () => {
    const { session } = await operator("agent_editor", [
      PERMISSIONS.AGENT_SETTING_READ,
      PERMISSIONS.AGENT_SETTING_UPDATE,
    ]);
    const initial = await session.request(path);
    expect(await initial.json()).toMatchObject({
      groups: expect.arrayContaining([
        expect.objectContaining({
          id: "agent",
          items: expect.arrayContaining([
            expect.objectContaining({ key, source: "default", value: true }),
          ]),
        }),
      ]),
    });
    expect(
      (await session.json(path + "/general", "PATCH", { [siteNameSetting.key]: "New name" }))
        .status,
    ).toBe(404);
    expect(
      (await session.json(group, "PATCH", { ...patch, [siteNameSetting.key]: "New name" })).status,
    ).toBe(400);
    expect((await session.json(group, "PATCH", { [key]: "false" })).status).toBe(400);
    expect((await session.json(reset, "POST", { keys: [siteNameSetting.key] })).status).toBe(400);
    await expectPolicy(true);

    const byKey = "/api/configs/by-key/" + key;
    expect((await admin.request(byKey)).status).toBe(404);
    const saved = await session.json(group, "PATCH", patch);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          key,
          source: "config",
          value: false,
          updatedByName: "agent_editor",
        }),
      ]),
    });
    await expectPolicy(false);
    expect(await (await admin.request(byKey)).json()).toMatchObject({
      isBuiltin: true,
      configValue: "false",
    });
    expect(await harness.redis.get(configCacheKey(key))).toBeTruthy();
    const restored = await session.json(reset, "POST", { keys: [key] });
    expect(restored.status).toBe(200);
    expect(await restored.json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ key, source: "default", value: true }),
      ]),
    });
    expect(await harness.redis.get(configCacheKey(key))).toBeNull();
    await expectPolicy(true);
    const logs = await harness.db
      .select({ action: schema.sysAuditLogs.action, payload: schema.sysAuditLogs.payload })
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.statusCode, 200));
    expect(logs).toContainEqual({
      action: "agent:setting:update",
      payload: expect.objectContaining({ before: { [key]: null }, after: patch }),
    });
    expect(logs).toContainEqual({
      action: "agent:setting:reset",
      payload: expect.objectContaining({ before: patch, after: { [key]: null } }),
    });
  });

  it("protects Agent overrides in System Configs and validates raw writes", async () => {
    const input = { configKey: key, configValue: "false", name: "Override", isBuiltin: false };
    const create = (configValue: string) =>
      admin.json("/api/configs", "POST", { ...input, configValue });
    const custom = await admin.json("/api/configs", "POST", { ...input, configKey: "custom.key" });
    expect(custom.status).toBe(201);
    const { id } = (await custom.json()) as { id: number };
    expect((await admin.json("/api/configs/" + id, "PATCH", { configKey: key })).status).toBe(409);
    expect((await create("no")).status).toBe(400);
    const created = await create("false");
    expect(created.status).toBe(201);
    const config = (await created.json()) as { id: number };
    expect(config).toMatchObject({ isBuiltin: true, managedGroup: "agent" });
    const url = "/api/configs/" + config.id;
    expect((await admin.request(url, { method: "DELETE" })).status).toBe(409);
    expect((await admin.json(url, "PATCH", { configKey: "another.key" })).status).toBe(409);
    expect((await admin.json(url, "PATCH", { isBuiltin: false })).status).toBe(409);
    expect((await admin.json(url, "PATCH", { configValue: "0" })).status).toBe(400);
    await expectPolicy(false);
    expect((await admin.json(url, "PATCH", { configValue: "true" })).status).toBe(200);
    await expectPolicy(true);
    expect((await admin.json(reset, "POST", {})).status).toBe(200);
  });
});
