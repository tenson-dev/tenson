import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";

import { fakeText } from "@tenson/agent/testing";
import { createFieldCryptoKeyRing, decryptField, FieldCryptoError, schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createOpenApiDocument } from "../../src/app-routes";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_FIELD_ENCRYPTION_KEY,
  type TestSession,
} from "../support/harness";

const scenesPath = "/api/agents/settings/scenes";

const path = "/api/agents/models";
const model = {
  contextWindow: null,
  inputPricePerMillion: null,
  outputPricePerMillion: null,
  name: "demo-chat",
  displayName: "Demo Chat",
  type: "llm",
  supportsVision: false,
  enabled: true,
};
const connection = {
  name: "Gateway",
  provider: "custom",
  baseUrl: "",
  accountId: "",
  gatewayId: "",
};

describe("Agent Model management", () => {
  let h: ApiTestHarness;
  let admin: TestSession;

  const calls: { url?: string; authorization?: string }[] = [];
  const server = createServer((req, res) => {
    calls.push({ url: req.url, authorization: req.headers.authorization });
    if (req.url === "/api/version") return res.end(JSON.stringify({ version: "0.40.22" }));
    if (req.url === "/api/tags")
      return res.end(
        JSON.stringify({
          models: [
            {
              name: "qwen3:4b",
              size: 1024,
              modified_at: "2026-11-06T12:00:00.123456789+08:00",
              digest: "internal",
            },
          ],
        }),
      );
    if (req.url === "/api/pull") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (body !== JSON.stringify({ model: "qwen3:4b", stream: true })) {
          res.writeHead(400);
          res.end();
          return;
        }
        res.write('{"status":"pulling","completed":1,"total":2}\n');
        res.end('{"status":"success"}\n');
      });
      return;
    }
    if (req.url === "/v1/audio/transcriptions") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ text: "" }));
    }
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: [{ id: "one", name: "First", token: req.headers.authorization }, { id: "two" }],
        }),
      );
      return;
    }
    const failed = req.url?.startsWith("/failed/");
    res.writeHead(failed ? 401 : 200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        failed
          ? { error: req.headers.authorization }
          : { choices: [{ message: { role: "assistant", content: "OK" } }] },
      ),
    );
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    connection.baseUrl = `http://127.0.0.1:${port}/v1`;
    h = await createApiTestHarness({
      seed: true,
      agent: { adapter: fakeText() },
      // 目录、连接、下载和场景校验在同一测试窗口内共用管理员的写入额度。
      rateLimit: { mutation: { windowMs: 60_000, max: 150 } },
      ollamaBaseUrl: new URL(connection.baseUrl).origin,
      modelAllowedHosts: [new URL(connection.baseUrl).host],
    });
    admin = await h.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await h?.dispose();
    await server[Symbol.asyncDispose]();
  });

  it("creates a model and lists its shared connection without disclosing the record-bound credential", async () => {
    const apiKey = "sk-api-write-only-123456";
    const response = await admin.json(path, "POST", {
      ...model,
      connection: { ...connection, apiKey },
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as { id: string; connectionId: string };
    expect(created).toEqual({
      ...model,
      reasoningEfforts: null,
      id: expect.any(String),
      connectionId: expect.any(String),
    });

    const list = await admin.request(path);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({
      items: expect.arrayContaining([created]),
      reasoningEfforts: {},
      connections: expect.arrayContaining([
        { ...connection, id: created.connectionId, hasApiKey: true },
      ]),
      providers: expect.arrayContaining([
        expect.objectContaining({ id: "custom", types: expect.arrayContaining(["llm"]) }),
      ]),
    });
    const [stored] = await h.db
      .select()
      .from(schema.agentModelConnections)
      .where(eq(schema.agentModelConnections.id, created.connectionId));
    expect(stored?.apiKeyEncrypted).toContain(":aad1:");
    expect(stored?.apiKeyEncrypted).not.toContain(apiKey);
    const audits = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "agent:model:create"));
    expect(audits).toContainEqual(
      expect.objectContaining({ payload: { before: null, after: created } }),
    );
    expect(JSON.stringify(audits)).not.toContain(apiKey);
    expect(JSON.stringify(audits)).not.toContain(stored?.apiKeyEncrypted);
  });

  it("stores and clears model overrides independently of the preset window", async () => {
    const prices = { contextWindow: 4096, inputPricePerMillion: 0, outputPricePerMillion: 1750000 };
    const response = await admin.json(path, "POST", {
      ...model,
      ...prices,
      connection: { ...connection, name: "Pricing" },
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as { id: string; connectionId: string };
    expect(created).toMatchObject(prices);
    const target = `${path}/${created.id}`;
    const body = { ...model, connectionId: created.connectionId };
    for (const invalid of [
      { contextWindow: 0 },
      { inputPricePerMillion: -1 },
      { outputPricePerMillion: 0.5 },
    ]) {
      expect((await admin.json(target, "PUT", { ...body, ...invalid })).status).toBe(400);
    }
    const cleared = {
      contextWindow: null,
      inputPricePerMillion: null,
      outputPricePerMillion: null,
    };
    expect(await (await admin.json(target, "PUT", { ...body, ...cleared })).json()).toMatchObject(
      cleared,
    );
    expect(await (await admin.request(path)).json()).toMatchObject({
      providers: expect.arrayContaining([
        expect.objectContaining({
          id: "openai",
          models: expect.arrayContaining([
            expect.objectContaining({ name: "gpt-6.3-astra", contextWindow: 128000 }),
          ]),
        }),
      ]),
    });
  });

  it("preserves other references when switching, disabling or deleting a model and releases the last unused connection", async () => {
    const first = await admin.json(path, "POST", {
      ...model,
      connection: { ...connection, name: "Shared" },
    });
    const { id, connectionId } = (await first.json()) as { id: string; connectionId: string };
    const second = await admin.json(path, "POST", {
      ...model,
      connectionId,
      displayName: "",
      name: "second",
    });
    expect(second.status).toBe(201);
    const sibling = (await second.json()) as { id: string };
    const disabled = await admin.json(`${path}/${id}`, "PUT", {
      ...model,
      enabled: false,
      connectionId,
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toEqual({
      ...model,
      reasoningEfforts: null,
      id,
      enabled: false,
      connectionId,
    });
    const moved = await admin.json(`${path}/${id}`, "PUT", {
      ...model,
      connection: { ...connection, name: "New" },
    });
    expect(moved.status).toBe(200);
    const next = (await moved.json()) as { connectionId: string };
    expect(next.connectionId).not.toBe(connectionId);
    const list = async () =>
      (await (await admin.request(path)).json()) as { connections: { id: string }[] };
    expect((await list()).connections.map((c) => c.id)).toEqual(
      expect.arrayContaining([connectionId, next.connectionId]),
    );
    const rebound = await admin.json(`${path}/${sibling.id}`, "PUT", {
      ...model,
      connectionId: next.connectionId,
    });
    expect(rebound.status).toBe(200);
    expect((await admin.json(`${path}/${id}`, "DELETE")).status).toBe(200);
    expect((await list()).connections).toContainEqual(
      expect.objectContaining({ id: next.connectionId }),
    );
    expect((await admin.json(`${path}/${sibling.id}`, "DELETE")).status).toBe(200);
    expect((await admin.json(`${path}/${id}`, "DELETE")).status).toBe(404);
    for (const released of [connectionId, next.connectionId]) {
      const reuse = await admin.json(path, "POST", { ...model, connectionId: released });
      expect(reuse.status).toBe(404);
    }
  });

  it("lists and pulls installed models only on the deployment's Ollama service", async () => {
    const status = await admin.request(path + "/ollama");
    expect(await status.json()).toEqual({
      address: new URL(connection.baseUrl).origin,
      version: "0.40.22",
      models: [
        { name: "qwen3:4b", size: 1024, modified_at: "2026-11-06T12:00:00.123456789+08:00" },
      ],
    });
    const pull = (body: object) => admin.json(path + "/ollama/pull", "POST", body);
    expect((await pull({ model: "qwen3:4b", address: "https://example.com" })).status).toBe(400);
    expect((await pull({ model: "other.example/library/qwen3" })).status).toBe(400);
    const result = await pull({ model: "qwen3:4b" });
    expect(result.headers.get("content-type")).toContain("application/x-ndjson");
    expect(await result.text()).toBe(
      '{"status":"pulling","completed":1,"total":2}\n{"status":"success"}\n',
    );
    expect((await pull({ model: "unknown" })).status).toBe(400);
  });

  it("validates shared destinations, provider support and required credentials before writing", async () => {
    const create = (fields: Partial<typeof connection> & { apiKey?: string }, type = "llm") =>
      admin.json(path, "POST", {
        ...model,
        type,
        connection: { ...connection, name: "Validation", ...fields },
      });
    const invalid = await create({ baseUrl: "http://127.0.0.1:1/v1" });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      messageKey: "errors.agentModelConnectionInvalid",
    });
    expect(
      (await create({ provider: "openai", baseUrl: "https://api.openai.com/v1" })).status,
    ).toBe(400);
    expect((await create({ provider: "ollama" }, "asr")).status).toBe(400);
    expect(
      (await create({ provider: "ollama", baseUrl: connection.baseUrl + "/override" })).status,
    ).toBe(400);
    const created = await create({ provider: "ollama" });
    expect(created.status).toBe(201);
    const { connectionId } = (await created.json()) as { connectionId: string };
    expect((await admin.json(path, "POST", { ...model, connectionId })).status).toBe(409);
    expect((await admin.json(path + "/test", "POST", { ...model, connectionId })).status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ url: "/v1/chat/completions", authorization: undefined });
    expect((await create({})).status).toBe(409);
    expect(
      (await admin.json(path, "POST", { ...model, connectionId, type: "rerank" })).status,
    ).toBe(400);
    expect(
      (await admin.json(path, "POST", { ...model, connectionId, name: "embeddinggemma" })).status,
    ).toBe(400);
    expect((await admin.json(path, "POST", { ...model, connectionId, connection })).status).toBe(
      400,
    );
    expect((await admin.json(path, "POST", model)).status).toBe(400);
  });

  it("retains the credential only on an unchanged destination and never changes a shared provider", async () => {
    const settings = { ...connection, name: "Write-only" };
    const created = await admin.json(path, "POST", {
      ...model,
      connection: { ...settings, apiKey: "private-old-key" },
    });
    const { connectionId } = (await created.json()) as { connectionId: string };
    const edit = (changes: Partial<typeof settings> & { apiKey?: string }) =>
      admin.json(`${path}/connections/${connectionId}`, "PUT", { ...settings, ...changes });
    const before = await h.db
      .select()
      .from(schema.agentModelConnections)
      .where(eq(schema.agentModelConnections.id, connectionId));
    const renamed = await edit({ name: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({
      ...settings,
      id: connectionId,
      name: "Renamed",
      hasApiKey: true,
    });
    const after = await h.db
      .select()
      .from(schema.agentModelConnections)
      .where(eq(schema.agentModelConnections.id, connectionId));
    expect(after[0]?.apiKeyEncrypted).toEqual(before[0]?.apiKeyEncrypted);
    const baseUrl = `${connection.baseUrl}/other`;
    const denied = await edit({ baseUrl });
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ messageKey: "errors.agentModelCredentialReplace" });
    expect((await edit({ provider: "ollama", apiKey: "another-key" })).status).toBe(400);
    const changed = await edit({ baseUrl, apiKey: "private-new-key" });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({
      ...settings,
      id: connectionId,
      hasApiKey: true,
      baseUrl,
    });
    const audits = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.path, `${path}/connections/${connectionId}`));
    expect(JSON.stringify(audits)).not.toMatch(
      /private-old-key|private-new-key|another-key|:aad1:/,
    );
    expect(audits).toContainEqual(
      expect.objectContaining({
        action: "agent:model:update",
        payload: expect.objectContaining({
          before: expect.objectContaining({ name: "Renamed" }),
          after: expect.objectContaining({ baseUrl }),
          meta: expect.objectContaining({ keyReplaced: true }),
        }),
      }),
    );
  });

  it("tests a draft or existing connection without persistence, rejecting overrides and redacting failures", async () => {
    calls.length = 0;
    const baseUrl = new URL(connection.baseUrl).origin;
    const draft = {
      ...connection,
      name: "Probe",
      baseUrl: `${baseUrl}/v1`,
      apiKey: "temporary-key",
    };
    const test = (body: object) => admin.json(`${path}/test`, "POST", { ...model, ...body });
    const initial = await (await admin.request(path)).json();
    const checked = await test({ connection: draft });
    expect(checked.status).toBe(200);
    expect(await checked.json()).toEqual({ ok: true });
    expect(await (await admin.request(path)).json()).toEqual(initial);
    const saved = await admin.json(path, "POST", {
      ...model,
      connection: { ...draft, apiKey: "stored-key" },
    });
    const { connectionId } = (await saved.json()) as { connectionId: string };
    expect((await test({ connectionId })).status).toBe(200);
    expect(
      (await test({ connectionId, connection: { ...draft, baseUrl: `${baseUrl}/other` } })).status,
    ).toBe(400);
    const denied = await test({ connection: { ...draft, baseUrl: `${baseUrl}/failed` } });
    expect(denied.status).toBe(400);
    const error = await denied.json();
    expect(error).toMatchObject({ messageKey: "errors.agentModelProbeFailed" });
    expect(JSON.stringify(error)).not.toContain("temporary-key");
    expect(calls).toEqual([
      { url: "/v1/chat/completions", authorization: "Bearer temporary-key" },
      { url: "/v1/chat/completions", authorization: "Bearer stored-key" },
      { url: "/failed/chat/completions", authorization: "Bearer temporary-key" },
    ]);
    const audits = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "agent:model:test"));
    expect(audits).toContainEqual(
      expect.objectContaining({
        payload: { meta: expect.objectContaining({ connectionId, ok: true }) },
      }),
    );
    expect(audits).toContainEqual(
      expect.objectContaining({
        payload: { meta: expect.objectContaining({ ok: false }) },
      }),
    );
    expect(JSON.stringify(audits)).not.toMatch(/temporary-key|stored-key|:aad1:/);
  });

  it("discovers draft and saved connections without persisting the draft or exposing the upstream payload", async () => {
    const { provider, baseUrl, accountId, gatewayId } = connection;
    const draft = { provider, baseUrl, accountId, gatewayId, apiKey: "discovery-secret" };
    const before = await (await admin.request(path)).json();
    calls.length = 0;
    const expected = {
      source: "server",
      items: [
        { name: "one", displayName: "First", supportsVision: false },
        { name: "two", displayName: "", supportsVision: false },
      ],
    };
    const found = await admin.json(path + "/discover", "POST", { connection: draft, type: "llm" });
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual(expected);
    expect(await (await admin.request(path)).json()).toEqual(before);

    const create = await admin.json(path + "/batch", "POST", {
      connection: { ...draft, name: "From directory" },
      type: "llm",
      enabled: false,
      items: expected.items,
    });
    expect(create.status).toBe(201);
    const { items } = (await create.json()) as { items: { id: string; connectionId: string }[] };
    const connectionId = items[0]!.connectionId;
    expect(items).toHaveLength(2);
    for (const item of items)
      expect(item).toMatchObject({
        connectionId,
        type: "llm",
        supportsVision: false,
        enabled: false,
      });
    const saved = await admin.json(path + "/discover", "POST", { connectionId, type: "llm" });
    expect(await saved.json()).toEqual(expected);
    expect(calls).toEqual(
      Array(2).fill({ url: "/v1/models", authorization: "Bearer discovery-secret" }),
    );
    const mixed = await admin.json(path + "/discover", "POST", {
      connection: draft,
      connectionId,
      type: "llm",
    });
    expect(mixed.status).toBe(400);
    const failed = await admin.json(path + "/discover", "POST", {
      connection: { ...draft, baseUrl: baseUrl.replace("/v1", "/failed") },
      type: "llm",
    });
    expect(failed.status).toBe(400);
    expect(await failed.json()).toMatchObject({ messageKey: "errors.agentModelDiscoveryFailed" });
    expect(calls).toHaveLength(3);
    const audits = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, PERMISSIONS.AGENT_MODEL_CREATE));
    expect(audits).toContainEqual(
      expect.objectContaining({
        payload: {
          meta: expect.objectContaining({ operation: "discover", connectionId, count: 2 }),
        },
      }),
    );
    expect(JSON.stringify(audits)).not.toContain("discovery-secret");
    for (const item of items) await admin.json(path + "/" + item.id, "DELETE");
    expect(await (await admin.request(path)).json()).toEqual(before);
  });

  it("inserts only one concurrent selection and rejects a conflicting batch as a whole", async () => {
    const created = await admin.json(path, "POST", {
      ...model,
      connection: { ...connection, name: "Existing discovery" },
    });
    const { connectionId } = (await created.json()) as { connectionId: string };
    const one = { name: "one", displayName: "First" };
    const two = { name: "two", displayName: "Second" };
    const submit = (items: (typeof one)[]) =>
      admin.json(path + "/batch", "POST", { connectionId, type: "llm", enabled: true, items });
    expect((await submit([one, one])).status).toBe(400);
    expect((await submit([])).status).toBe(400);
    const both = await Promise.all([submit([one]), submit([one])]);
    expect(both.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 409]);
    expect((await submit([two, one])).status).toBe(409);
    const rows = await h.db
      .select()
      .from(schema.agentModels)
      .where(eq(schema.agentModels.connectionId, connectionId));
    expect(rows.map((row) => row.name).sort()).toEqual(["demo-chat", "one"]);
    expect(
      (
        await admin.json(path + "/batch", "POST", {
          connectionId,
          type: "embedding",
          enabled: true,
          items: [one],
        })
      ).status,
    ).toBe(201);
    const invalid = await admin.json(path + "/batch", "POST", {
      connection: {
        ...connection,
        provider: "openai",
        name: "Test rejected",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "batch-key",
      },
      type: "llm",
      enabled: true,
      items: [one, { name: "text-embedding-3-small", displayName: "" }],
    });
    expect(invalid.status).toBe(400);
    expect(
      await h.db
        .select()
        .from(schema.agentModelConnections)
        .where(eq(schema.agentModelConnections.name, "Test rejected")),
    ).toHaveLength(0);
  });

  it("verifies and rotates record-bound connection credentials through the field rotation CLI", async () => {
    const apiKey = "rotate-private-value";
    const created = await admin.json(path, "POST", {
      ...model,
      connection: { ...connection, name: "Rotation", apiKey },
    });
    expect(created.status).toBe(201);
    const { connectionId } = (await created.json()) as { connectionId: string };
    const table = schema.agentModelConnections;
    const second = await admin.json(path, "POST", {
      ...model,
      connection: { ...connection, name: "Resume rotation", apiKey: "second-key" },
    });
    expect(second.status).toBe(201);
    const readEncrypted = async () => {
      const [row] = await h.db.select().from(table).where(eq(table.id, connectionId));
      return row!.apiKeyEncrypted!;
    };
    const v2 = "22".repeat(32);
    async function run(...args: string[]) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "src/scripts/reencrypt-fields.ts", ...args],
        {
          env: {
            ...process.env,
            NODE_ENV: "test",
            DATABASE_URL: h.databaseUrl,
            FIELD_ENCRYPTION_KEY: v2,
            FIELD_ENCRYPTION_KEY_VERSION: "v2",
            FIELD_ENCRYPTION_LEGACY_KEYS: `v1:${TEST_FIELD_ENCRYPTION_KEY}`,
            BLIND_INDEX_KEY: "33".repeat(32),
          },
        },
      );
      expect(stdout).not.toMatch(/rotate-private-value|:aad1:/);
      const entries = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { target?: string; changed: number; afterId: string });
      return entries.findLast((entry) => entry.target === "agent_model_connections");
    }
    const before = await readEncrypted();
    expect(before).toMatch(/^v1:aad1:/);
    const dry = await run("--dry-run");
    expect(dry).toMatchObject({ dryRun: true, complete: true });
    expect(dry?.changed).toBeGreaterThan(1);
    expect(await readEncrypted()).toBe(before);
    const checkpoint = await run("--batch-size", "1", "--max-batches", "1");
    expect(checkpoint).toMatchObject({
      changed: 1,
      complete: false,
      afterId: expect.stringMatching(/^agent_model_connections:/),
    });
    expect(await run("--after-id", checkpoint!.afterId)).toMatchObject({
      changed: dry!.changed - 1,
      dryRun: false,
      complete: true,
    });
    const encrypted = await readEncrypted();
    const v2Only = createFieldCryptoKeyRing({
      primaryVersion: "v2",
      primaryKeyHex: v2,
      allowLegacyFormats: false,
    });
    const context = {
      table: "agent_model_connections",
      column: "api_key_encrypted",
      recordId: connectionId,
    };
    expect(decryptField(encrypted, v2Only, context)).toBe(apiKey);
    expect(() => decryptField(encrypted, v2Only, { ...context, recordId: "other" })).toThrow(
      FieldCryptoError,
    );
    expect(await run()).toMatchObject({ changed: 0, complete: true });
    expect(await readEncrypted()).toBe(encrypted);
  }, 120_000);

  it("runs an independent request on a saved model and audits only metadata", async () => {
    const apiKey = "debug-write-only-key";
    const saved = await admin.json(path, "POST", {
      ...model,
      connection: { ...connection, name: "Debug", apiKey },
    });
    const { id } = (await saved.json()) as { id: string };
    const url = `${path}/${id}/debug`;
    const body = { type: "llm", input: "private test prompt", maxTokens: 128 };
    const result = await admin.json(url, "POST", body);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      ok: true,
      elapsedMs: expect.any(Number),
      response: { type: "llm", text: "OK" },
    });
    expect(calls.at(-1)).toEqual({
      url: "/v1/chat/completions",
      authorization: `Bearer ${apiKey}`,
    });
    const audits = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, PERMISSIONS.AGENT_MODEL_TEST));
    expect(audits.some((row) => JSON.stringify(row.payload).includes(id))).toBe(true);
    expect(JSON.stringify(audits)).not.toContain(body.input);
    expect(JSON.stringify(audits)).not.toContain(apiKey);
    const count = calls.length;
    for (const bad of [
      { ...body, connection },
      { ...body, input: " " },
      { ...body, image: { mime: "image/png", data: "iVBORw==" } },
      { ...body, reasoningEffort: "high" },
      { type: "embedding", input: "test" },
    ]) {
      expect((await admin.json(url, "POST", bad)).status).toBe(400);
    }
    expect(calls).toHaveLength(count);
  });

  it("enforces model Permissions independently and blocks Impersonation", async () => {
    const role = await admin.json("/api/roles", "POST", {
      name: "Model tester",
      code: "model_tester",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.AGENT_MODEL_LIST, PERMISSIONS.AGENT_MODEL_TEST],
    });
    expect(role.status).toBe(201);
    const { id: roleId } = (await role.json()) as { id: number };
    const user = await h.createUser({
      username: "model_tester",
      name: "Model tester",
      password: "Password123!",
      email: "model_tester@example.test",
      deptId: h.seeded!.rootDepartment.id,
    });
    const tester = await h.signIn("model_tester", "Password123!");
    const input = { type: "llm", input: "Check permissions", maxTokens: 64 };
    const streamBody = { messages: [{ role: "user", content: input.input }] };
    expect(
      (await tester.json(`${path}/${crypto.randomUUID()}/debug/stream`, "POST", streamBody)).status,
    ).toBe(403);
    expect((await tester.json(`${path}/${crypto.randomUUID()}/debug`, "POST", input)).status).toBe(
      403,
    );
    expect((await tester.json(path + "/ollama/pull", "POST", { model: "qwen3:4b" })).status).toBe(
      403,
    );
    expect((await tester.request(path)).status).toBe(403);
    expect((await tester.json(`${path}/test`, "POST", { ...model, connection })).status).toBe(403);
    expect((await admin.json(`/api/users/${user.id}`, "PATCH", { roleIds: [roleId] })).status).toBe(
      200,
    );
    const draft = { ...model, connection: { ...connection, name: "Read only" } };
    const saved = await admin.json(path, "POST", draft);
    const { id, connectionId } = (await saved.json()) as { id: string; connectionId: string };
    expect((await tester.request(path)).status).toBe(200);
    expect((await tester.json(`${path}/${id}/debug`, "POST", input)).status).toBe(200);
    expect((await tester.json(`${path}/test`, "POST", { ...model, connectionId })).status).toBe(
      200,
    );
    expect((await tester.json(path, "POST", draft)).status).toBe(403);
    expect((await tester.json(scenesPath, "PUT", {})).status).toBe(403);
    expect(
      (await tester.json(path + "/discover", "POST", { connectionId, type: "llm" })).status,
    ).toBe(403);
    expect(
      (
        await tester.json(path + "/batch", "POST", {
          connectionId,
          type: "llm",
          enabled: true,
          items: [{ name: "n", displayName: "" }],
        })
      ).status,
    ).toBe(403);
    expect((await tester.json(`${path}/${id}`, "PUT", draft)).status).toBe(403);
    expect((await tester.json(`${path}/${id}`, "DELETE")).status).toBe(403);
    expect(
      (await tester.json(`${path}/connections/${connectionId}`, "PUT", draft.connection)).status,
    ).toBe(403);

    const impersonation = await admin.json(`/api/users/${user.id}/impersonate`, "POST");
    expect(impersonation.status).toBe(200);
    const impersonated = createTestSession(h.app, impersonation.headers.getSetCookie());
    expect((await impersonated.request(path)).status).toBe(403);
    expect((await impersonated.json(scenesPath, "PUT", {})).status).toBe(403);
    expect((await impersonated.json(`${path}/${id}/debug/stream`, "POST", streamBody)).status).toBe(
      403,
    );
    expect((await impersonated.json(`${path}/${id}/debug`, "POST", input)).status).toBe(403);
    expect(
      (await impersonated.json(path + "/discover", "POST", { connectionId, type: "llm" })).status,
    ).toBe(403);
    expect(
      (
        await impersonated.json(path + "/batch", "POST", {
          connectionId,
          type: "llm",
          enabled: true,
          items: [{ name: "n", displayName: "" }],
        })
      ).status,
    ).toBe(403);
    expect((await impersonated.json(`${path}/test`, "POST", draft)).status).toBe(403);
  });

  it("cleans up a connection when the last two models are deleted concurrently", async () => {
    const created = await admin.json(path, "POST", {
      ...model,
      connection: { ...connection, name: "Concurrent" },
    });
    const { id, connectionId } = (await created.json()) as { id: string; connectionId: string };
    const sibling = await admin.json(path, "POST", { ...model, connectionId, name: "second" });
    const { id: otherId } = (await sibling.json()) as { id: string };
    const results = await Promise.all(
      [id, otherId].map((value) => admin.json(`${path}/${value}`, "DELETE")),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect((await admin.json(path, "POST", { ...model, connectionId })).status).toBe(404);
  });

  it("lists reasoning efforts for the saved provider, model ID and actual request protocol", async () => {
    async function register(provider: string, name: string, baseUrl: string) {
      const result = await admin.json(path, "POST", {
        ...model,
        name,
        connection: {
          ...connection,
          name: provider + "-" + name,
          provider,
          baseUrl,
          apiKey: "test",
        },
      });
      expect(result.status).toBe(201);
      return ((await result.json()) as { id: string }).id;
    }
    const luna = await register("openai", "gpt-6-luna", "https://api.openai.com/v1");
    const custom = await register("custom", "gpt-6-luna", connection.baseUrl);
    const unknown = await register("openai", "other", "https://api.openai.com/v1");
    const deepseek = await register("deepseek", "deepseek-flash", "https://api.deepseek.com");
    const claude = await register("anthropic", "claude-sonnet-5-5", "https://api.anthropic.com/v1");
    const gemini = await register(
      "gemini",
      "gemini-4-carbon",
      "https://generativelanguage.googleapis.com/v1beta/openai",
    );
    const gateway = await register("llmgateway", "gemini-4-carbon", "https://api.llmgateway.io/v1");
    const routed = await register(
      "openrouter",
      "google/gemini-4-carbon",
      "https://openrouter.ai/api/v1",
    );
    const pro = await register("openai", "gpt-5.4-pro", "https://api.openai.com/v1");
    const qwen = await register(
      "bailian",
      "qwen4-max",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
    );
    const { reasoningEfforts } = (await (await admin.request(path)).json()) as {
      reasoningEfforts: Record<string, unknown>;
    };
    const standard = ["none", "low", "medium", "high", "xhigh", "max"];
    expect(reasoningEfforts).toMatchObject({
      [luna]: {
        responses: standard,
        "chat-completions": standard,
        chatCompletionsWithTools: ["none"],
        debug: standard,
      },
      [deepseek]: {
        responses: ["none", "low", "high", "max"],
        "chat-completions": ["low", "high", "max"],
        debug: ["low", "high", "max"],
      },
    });
    expect(reasoningEfforts[claude]).toEqual({
      anthropic: ["low", "medium", "high", "xhigh", "max"],
      debug: ["low", "medium", "high", "xhigh", "max"],
    });
    expect(reasoningEfforts[gemini]).toEqual({
      gemini: ["low", "medium", "high"],
      "chat-completions": ["low", "medium", "high"],
      debug: ["low", "medium", "high"],
    });
    expect(reasoningEfforts[gateway]).toMatchObject({ debug: ["medium", "high"] });
    expect(reasoningEfforts[routed]).toMatchObject({ responses: ["low", "medium", "high"] });
    expect(reasoningEfforts[pro]).toEqual({ responses: ["medium", "high", "xhigh"] });
    expect(reasoningEfforts[qwen]).toMatchObject({ debug: ["none", "low", "high", "xhigh"] });
    expect(reasoningEfforts[custom]).toBeUndefined();
    expect(reasoningEfforts[unknown]).toBeUndefined();
  });

  it("leaves Model Assignments unchanged after speech discovery, registration and testing", async () => {
    const before = await h.db
      .select()
      .from(schema.agentModelAssignments)
      .orderBy(schema.agentModelAssignments.slot);
    const { provider, baseUrl, accountId, gatewayId } = connection;
    const draft = { provider, baseUrl, accountId, gatewayId };
    const found = await admin.json(path + "/discover", "POST", { connection: draft, type: "asr" });
    expect(found.status).toBe(200);
    const { items } = (await found.json()) as { items: { name: string }[] };
    const speech = { ...model, name: items[0]!.name, type: "asr" };
    const created = await admin.json(path, "POST", {
      ...speech,
      connection: { ...draft, name: "Unassigned speech" },
    });
    expect(created.status).toBe(201);
    const { id, connectionId } = (await created.json()) as { id: string; connectionId: string };
    expect((await admin.json(path + "/test", "POST", { ...speech, connectionId })).status).toBe(
      200,
    );
    expect(
      await h.db
        .select()
        .from(schema.agentModelAssignments)
        .orderBy(schema.agentModelAssignments.slot),
    ).toEqual(before);
    expect((await admin.json(path + "/" + id, "DELETE")).status).toBe(200);
  });

  it("uses the protocol of the test panel even when a scene uses Responses", async () => {
    const created = await admin.json(path, "POST", {
      ...model,
      name: "qwen3.8:27b",
      connection: { ...connection, name: "Local Qwen", provider: "ollama" },
    });
    expect(created.status).toBe(201);
    const { id, connectionId } = (await created.json()) as { id: string; connectionId: string };
    const vectors = await admin.json(path, "POST", {
      ...model,
      name: "embeddinggemma",
      type: "embedding",
      connectionId,
    });
    expect(vectors.status).toBe(201);
    const { id: embeddingModelId } = (await vectors.json()) as { id: string };
    const choice = { modelId: id, api: "responses", reasoningEffort: "medium" };
    const scenes = {
      chat: choice,
      memory: { ...choice, embeddingModelId },
      evaluation: { ...choice, samplePercent: 10 },
      attachmentTranscriptionModelId: null,
    };
    expect((await admin.json(scenesPath, "PUT", scenes)).status).toBe(200);
    const test = (reasoningEffort: string) =>
      admin.json(path + "/" + id + "/debug", "POST", {
        type: "llm",
        input: "hello",
        maxTokens: 128,
        reasoningEffort,
      });
    const count = calls.length;
    expect((await test("high")).status).toBe(400);
    expect(calls).toHaveLength(count);
    expect((await test("xhigh")).status).toBe(200);
    expect(calls.at(-1)?.url).toBe("/v1/chat/completions");
    const invalid = { ...scenes, evaluation: { ...scenes.evaluation, reasoningEffort: "xhigh" } };
    expect((await admin.json(scenesPath, "PUT", invalid)).status).toBe(400);
    expect(await (await admin.request(scenesPath)).json()).toMatchObject({ scenes });
  });

  it("saves independent model choices for conversations, memory and evaluations", async () => {
    const create = await admin.json(path, "POST", {
      ...model,
      name: "gpt-6-luna",
      connection: {
        ...connection,
        name: "Scene gateway",
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "scene-secret",
      },
    });
    expect(create.status).toBe(201);
    const { id, connectionId } = (await create.json()) as { id: string; connectionId: string };
    async function add(name: string, type: string, enabled = true) {
      const response = await admin.json(path, "POST", {
        ...model,
        name,
        type,
        enabled,
        connectionId,
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { id: string }).id;
    }
    const memoryId = await add("extract", "llm");
    const embeddingModelId = await add("embed", "embedding");
    const evaluationId = await add("gpt-5.4", "llm");
    const astra = await add("gpt-6.3-astra", "llm");
    const disabled = await add("disabled", "llm", false);
    const scenes = {
      chat: { modelId: id, api: "responses", reasoningEffort: "low" },
      memory: {
        modelId: memoryId,
        api: "chat-completions",
        reasoningEffort: null,
        embeddingModelId,
      },
      evaluation: {
        samplePercent: 10,
        modelId: evaluationId,
        api: "responses",
        reasoningEffort: "none",
      },
      attachmentTranscriptionModelId: null,
    };
    const save = (body: unknown) => admin.json(scenesPath, "PUT", body);
    const saved = await save(scenes);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual(scenes);
    const list = async () => (await admin.request(scenesPath)).json();
    expect(await list()).toMatchObject({
      scenes,
      models: expect.arrayContaining(
        [id, memoryId, embeddingModelId, evaluationId].map((id) => expect.objectContaining({ id })),
      ),
    });
    for (const invalid of [
      ...[undefined, null, -1, 101, 0.5].map((samplePercent) => ({
        ...scenes,
        evaluation: { ...scenes.evaluation, samplePercent },
      })),
      { ...scenes, chat: { ...scenes.chat, samplePercent: 10 } },
      { ...scenes, memory: { ...scenes.memory, embeddingModelId: id } },
      { ...scenes, chat: { ...scenes.chat, modelId: embeddingModelId } },
      { ...scenes, evaluation: { ...scenes.evaluation, modelId: disabled } },
      { ...scenes, chat: { ...scenes.chat, modelId: crypto.randomUUID() } },
      { ...scenes, chat: { ...scenes.chat, api: "unknown" } },
      { ...scenes, chat: { ...scenes.chat, reasoningEffort: "unknown" } },
      { ...scenes, chat: { ...scenes.chat, reasoningEffort: "minimal" } },
      { ...scenes, chat: { ...scenes.chat, api: "chat-completions" } },
      { ...scenes, chat: { modelId: id, api: "chat-completions", reasoningEffort: null } },
      { ...scenes, chat: { modelId: astra, api: "chat-completions", reasoningEffort: "high" } },
      { ...scenes, memory: { ...scenes.memory, reasoningEffort: "high" } },
      { ...scenes, evaluation: { ...scenes.evaluation, reasoningEffort: "max" } },
    ])
      expect((await save(invalid)).status).toBe(400);
    expect(await list()).toMatchObject({ scenes });
    expect(
      (await admin.json(path + "/" + id, "PUT", { ...model, connectionId, enabled: false })).status,
    ).toBe(409);
    expect(
      (await admin.json(path + "/" + id, "PUT", { ...model, connectionId, type: "embedding" }))
        .status,
    ).toBe(409);
    expect((await admin.json(path + "/" + embeddingModelId, "DELETE")).status).toBe(409);
    expect(
      (await admin.json(path + "/" + id, "PUT", { ...model, connectionId, name: "gpt-4o" })).status,
    ).toBe(409);
    expect(
      (
        await admin.json(path + "/" + id, "PUT", {
          ...model,
          name: "gpt-6-luna",
          connection: { ...connection, name: "Rebound" },
        })
      ).status,
    ).toBe(409);
    const completion = { modelId: id, api: "chat-completions" };
    const withTools = {
      ...scenes,
      chat: { ...completion, reasoningEffort: "none" },
      evaluation: { ...completion, reasoningEffort: "high", samplePercent: 100 },
    };
    expect((await save(withTools)).status).toBe(200);
    expect(await list()).toMatchObject({ scenes: withTools });
    const changed = {
      ...scenes,
      chat: { ...scenes.chat, modelId: evaluationId, reasoningEffort: "none" },
    };
    expect((await save(changed)).status).toBe(200);
    expect(await list()).toMatchObject({ scenes: changed });
    expect((await admin.json(path + "/" + id, "DELETE")).status).toBe(200);
  });

  it("mounts all static model contracts only when AI is enabled", async () => {
    const doc = (await (await h.app.request("/doc")).json()) as ReturnType<
      typeof createOpenApiDocument
    >;
    const enabled = createOpenApiDocument({ includeAgents: true });
    const disabled = createOpenApiDocument();
    for (const url of [
      path,
      `${path}/{id}`,
      `${path}/connections/{id}`,
      `${path}/test`,
      `${path}/{id}/debug`,
      scenesPath,
      path + "/discover",
      path + "/batch",
    ]) {
      expect(doc.paths?.[url]).toBeDefined();
      expect(doc.paths?.[url]).toEqual(enabled.paths?.[url]);
      expect(disabled.paths?.[url]).toBeUndefined();
    }
  });
});
