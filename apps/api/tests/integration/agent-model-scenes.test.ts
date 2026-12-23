import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { chat as invoke } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { REDIS_KEY_PREFIXES } from "../../src/lib/redis-namespaces";
import { createAgentModelSource } from "../../src/modules/agent/models/runtime";
import type { AgentModelScenes } from "../../src/modules/agent/models/schema";
import { agentTurn } from "../support/agent-turn";
import { createApiTestHarness, createTestSession } from "../support/harness";
import { moveModel } from "../support/model-target";

const scenesPath = "/api/agents/settings/scenes";

it("uses the saved chat, memory, embedding and evaluation connections on the next run", async ({
  onTestFinished,
}) => {
  const requests: { model: string; url?: string; authorization?: string; effort?: string }[] = [];
  const reembedded: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part: string) => {
      body += part;
    });
    req.on("end", () => {
      const { model, reasoning_effort, reasoning, stream, input } = JSON.parse(body);
      requests.push({
        model,
        url: req.url,
        authorization: req.headers.authorization,
        effort: reasoning_effort ?? reasoning?.effort,
      });
      if (model === "extract-primary" || model === "judge-primary") {
        res.writeHead(503);
        res.end();
        return;
      }
      if (req.url === "/v1/responses") {
        res.setHeader("content-type", "text/event-stream");
        const events = [
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            content_index: 0,
            output_index: 0,
            delta: "Hello there!",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_1",
              status: "completed",
              model,
              output: [],
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          },
        ];
        res.end(
          events
            .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
            .join(""),
        );
        return;
      }
      if (req.url === "/v1/embeddings") {
        if (model === "vector-next") reembedded.push(...input);
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            object: "list",
            model,
            data: [{ object: "embedding", index: 0, embedding: [1, 0] }],
            usage: { prompt_tokens: 1, total_tokens: 1 },
          }),
        );
        return;
      }
      const content =
        model === "extract"
          ? JSON.stringify({
              memories: [{ kind: "preference", text: "I like coffee", importance: 0.8 }],
            })
          : model === "judge"
            ? JSON.stringify({ relevance: true, tool_selection: true })
            : "Hello there!";
      const message = { role: "assistant", content };
      const result = {
        id: "chatcmpl_1",
        model,
        created: 1,
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      if (stream) {
        res.setHeader("content-type", "text/event-stream");
        res.end(
          "data: " +
            JSON.stringify({
              ...result,
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: message, finish_reason: "stop" }],
            }) +
            "\n\ndata: [DONE]\n\n",
        );
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          ...result,
          object: "chat.completion",
          choices: [{ index: 0, message, finish_reason: "stop" }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => server[Symbol.asyncDispose]());
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const scores: string[] = [];
  const h = await createApiTestHarness({
    seed: true,
    agent: {
      publishScore: async (score) => {
        scores.push(score.name);
      },
    },
    modelAllowedHosts: [host],
    ollamaBaseUrl: "http://" + host,
  });
  onTestFinished(() => h.dispose());
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  const admin = await h.signIn("admin", "Admin123!");
  const chat = (id: string) => admin.json("/api/agents/copilot/chat", "POST", agentTurn(id, id));
  expect((await chat("missing")).status).toBe(503);
  expect(requests).toEqual([]);
  const path = "/api/agents/models";
  async function register(name: string, type = "llm", provider = "custom") {
    const created = await admin.json(path, "POST", {
      name,
      type,
      enabled: true,
      displayName: "",
      connection: {
        name,
        provider,
        baseUrl: "http://" + host + "/v1",
        accountId: "",
        gatewayId: "",
        apiKey: provider === "custom" ? "key-" + name : undefined,
      },
    });
    expect(created.status).toBe(201);
    return ((await created.json()) as { id: string }).id;
  }
  const language = async (name: string): Promise<AgentModelScenes["chat"]> => ({
    modelId: await register(name),
    api: "chat-completions",
    reasoningEffort: null,
  });
  const scenes = {
    chat: await language("chat"),
    memory: {
      ...(await language("extract-primary")),
      fallbackModelIds: [await register("extract")],
      embeddingModelId: await register("vector", "embedding"),
    },
    evaluation: {
      ...(await language("judge-primary")),
      fallbackModelIds: [await register("judge")],
      samplePercent: 100,
    },
    attachmentTranscriptionModelId: null,
  };
  const save = async () => expect((await admin.json(scenesPath, "PUT", scenes)).status).toBe(200);
  await save();
  // A provider can stop accepting an effort after the assignment was saved.
  // A stale evaluation must affect the judge only, never block a conversation.
  const source = createAgentModelSource(h, [host]);
  await h.db
    .update(schema.agentModelAssignments)
    .set({ reasoningEffort: "high" })
    .where(eq(schema.agentModelAssignments.slot, "evaluation"));
  expect((await source.loadRunModels("copilot")).attachmentInputs?.transcription).toBeUndefined();
  await expect(source.loadEvaluationModel()).rejects.toThrow("reasoning effort");
  await save();
  await h.db
    .update(schema.agentModelAssignments)
    .set({ reasoningEffort: "high" })
    .where(eq(schema.agentModelAssignments.slot, "chat"));
  const stale = await chat("stale");
  expect(stale.status).toBe(503);
  expect(requests).toEqual([]);
  await save();
  const [embeddingModel] = await h.db
    .select()
    .from(schema.agentModels)
    .where(eq(schema.agentModels.id, scenes.memory.embeddingModelId));
  const [embeddingConnection] = await h.db
    .select()
    .from(schema.agentModelConnections)
    .where(eq(schema.agentModelConnections.id, embeddingModel!.connectionId));
  await h.db
    .update(schema.agentModelConnections)
    .set({ baseUrl: "invalid-endpoint" })
    .where(eq(schema.agentModelConnections.id, embeddingConnection!.id));
  expect((await source.loadRunModels("copilot")).memoryModels).toBeUndefined();
  expect(await (await admin.request("/api/agents/copilot/capabilities")).json()).toMatchObject({
    chatReady: true,
    memoryEnabled: false,
  });
  await h.db
    .update(schema.agentModelConnections)
    .set({ baseUrl: embeddingConnection!.baseUrl })
    .where(eq(schema.agentModelConnections.id, embeddingConnection!.id));
  // Account Center is the first access after upgrade, with both models enabled.
  const userId = h.seeded!.superAdminUserId;
  const threadId = createHash("sha256")
    .update(JSON.stringify([null, userId, null]))
    .digest("hex");
  const key = REDIS_KEY_PREFIXES.agentMemory + threadId;
  const id = randomUUID();
  const memories = "/api/agents/memories";
  const legacy = JSON.stringify({
    id,
    scope: { threadId, userId },
    kind: "fact",
    text: "Legacy fact",
    importance: 0.7,
    embedding: [0, 0, 1],
    embeddingModel: "retired",
    createdAt: Date.now(),
  });
  await h.redis.hset(key, id, legacy);
  expect(await (await admin.request(memories)).json()).toEqual([{ id, text: "Legacy fact" }]);
  expect(await h.redis.exists(key)).toBe(0);
  expect(await h.db.$count(schema.agentMemories, eq(schema.agentMemories.id, id))).toBe(1);
  const target = memories + "?id=" + id;
  expect((await admin.json(target, "DELETE")).status).toBe(200);
  expect((await admin.json(target, "DELETE")).status).toBe(404);
  expect(await (await admin.request(memories)).json()).toEqual([]);
  expect(requests).toEqual([]);

  const first = await chat("first");
  expect(first.status).toBe(200);
  expect(await first.text()).toContain("Hello there!");
  await vi.waitFor(() => expect(scores).toContain("relevance"), { timeout: 10000 });
  await expect
    .poll(async () => (await admin.request(memories)).json())
    .toMatchObject([{ text: "I like coffee" }]);
  expect(requests).toEqual(
    expect.arrayContaining(
      ["chat", "extract-primary", "extract", "vector", "judge-primary", "judge"].map((model) =>
        expect.objectContaining({
          model,
          authorization: "Bearer key-" + model,
          url: model === "vector" ? "/v1/embeddings" : "/v1/chat/completions",
        }),
      ),
    ),
  );
  const [stored] = await h.db.select().from(schema.agentMemories);
  expect(stored).toMatchObject({ userId, apiKeyId: "", text: "I like coffee", embedding: [1, 0] });
  expect(requests.every((r) => r.effort === undefined)).toBe(true);
  const pinned = await source.loadRunModels("copilot");
  const original = scenes.chat.modelId;
  scenes.chat = {
    modelId: await register("gpt-oss:20b", "llm", "ollama"),
    api: "responses",
    reasoningEffort: "medium",
  };
  scenes.memory.embeddingModelId = await register("vector-next", "embedding");
  scenes.evaluation.samplePercent = 0;
  await save();
  expect(pinned.evaluationSampleRate).toBe(1);
  expect((await source.loadRunModels("copilot")).evaluationSampleRate).toBe(0);
  requests.length = 0;
  expect(await (await chat("second")).text()).toContain("Hello there!");
  expect(requests.find((r) => r.model === "gpt-oss:20b")).toMatchObject({
    authorization: undefined,
    url: "/v1/responses",
    effort: "medium",
  });
  expect(requests.some((r) => r.model === "chat" || r.model === "vector")).toBe(false);
  expect(reembedded).toContain("I like coffee");
  const [refreshed] = await h.db.select().from(schema.agentMemories);
  expect(refreshed!.id).toBe(stored!.id);
  expect(refreshed!.embeddingModel).not.toBe(stored!.embeddingModel);
  await vi.waitFor(
    () =>
      expect(scores.filter((name) => name === "runtime_guard_pass").length).toBeGreaterThanOrEqual(
        2,
      ),
    { timeout: 10000 },
  );
  expect(requests.some((r) => r.model === "judge")).toBe(false);

  // Reassignment does not move an existing run. Rotating its connection must
  // stop further requests before even the old credential reaches the server.
  const deliver = async () => {
    const stream = invoke({
      adapter: pinned.adapter,
      threadId: "pinned",
      messages: [{ role: "user", content: "Continue" }],
    });
    const events = [];
    for await (const event of stream) events.push(event.type);
    return events;
  };
  expect(await deliver()).toContain("RUN_FINISHED");
  expect(requests.filter((row) => row.model === "chat")).toMatchObject([
    { authorization: "Bearer key-chat" },
  ]);
  const previous = await moveModel(h, original);
  expect(await deliver()).toContain("RUN_ERROR");
  expect(requests.filter((row) => row.model === "chat")).toHaveLength(1);
  await h.db
    .update(schema.agentModels)
    .set({ connectionId: previous })
    .where(eq(schema.agentModels.id, original));
  expect(await deliver()).toContain("RUN_FINISHED");
  expect(
    (
      await admin.json(path + "/connections/" + previous, "PUT", {
        name: "Rotated",
        provider: "custom",
        baseUrl: "http://" + host + "/v1",
        accountId: "",
        gatewayId: "",
        apiKey: "rotated-key",
      })
    ).status,
  ).toBe(200);
  expect(await deliver()).toContain("RUN_ERROR");
  expect(requests.filter((row) => row.model === "chat")).toHaveLength(2);
});

it("saves, reassigns and clears attachment transcription atomically with the other Model Assignments", async ({
  onTestFinished,
}) => {
  const host = "127.0.0.1:11434";
  const h = await createApiTestHarness({
    seed: true,
    agent: {},
    modelAllowedHosts: [host],
  });
  onTestFinished(() => h.dispose());
  const admin = await h.signIn("admin", "Admin123!");
  const path = "/api/agents/models";
  const list = async () => (await admin.request(scenesPath)).json();
  const save = (body: unknown) => admin.json(scenesPath, "PUT", body);
  const model = { type: "llm", name: "chat", displayName: "", enabled: true };
  const created = await admin.json(path, "POST", {
    ...model,
    connection: {
      name: "Speech service",
      provider: "custom",
      baseUrl: "http://" + host + "/v1",
      apiKey: "speech-secret",
      accountId: "",
      gatewayId: "",
    },
  });
  expect(created.status).toBe(201);
  const { id, connectionId } = (await created.json()) as typeof schema.agentModels.$inferSelect;
  async function add(name: string, type: string, enabled = true) {
    const result = await admin.json(path, "POST", { ...model, name, type, enabled, connectionId });
    expect(result.status).toBe(201);
    return ((await result.json()) as { id: string }).id;
  }
  const api = "chat-completions";
  const choice = { modelId: id, api, reasoningEffort: null } as const;
  const required = {
    chat: choice,
    memory: { ...choice, embeddingModelId: await add("vector", "embedding") },
    evaluation: { ...choice, samplePercent: 25 },
  };
  const speech = await add("speech", "asr");
  const replacement = await add("other", "asr");
  const disabled = await add("disabled", "asr", false);
  // A stored model may outlive the protocol supported by a provider.
  const stale = crypto.randomUUID();
  const [connection] = await h.db
    .insert(schema.agentModelConnections)
    .values({
      id: crypto.randomUUID(),
      name: "Old service",
      provider: "ollama",
      baseUrl: "http://" + host + "/v1",
      accountId: "",
      gatewayId: "",
    })
    .returning();
  await h.db.insert(schema.agentModels).values({
    ...model,
    id: stale,
    connectionId: connection!.id,
    type: "asr",
    name: "unsupported",
  });
  const unassigned = { ...required, attachmentTranscriptionModelId: null };
  const assigned = { ...required, attachmentTranscriptionModelId: speech };
  const reassigned = { ...required, attachmentTranscriptionModelId: replacement };
  const source = createAgentModelSource(h, [host]);
  const snapshot = async () =>
    (await source.loadRunModels("copilot")).attachmentInputs?.transcription;
  expect(await list()).toMatchObject({
    scenes: null,
    models: expect.arrayContaining([
      expect.objectContaining({ id: speech }),
      expect.objectContaining({ id: replacement }),
    ]),
  });
  for (const excluded of [stale, disabled]) {
    expect(await list()).toMatchObject({
      models: expect.not.arrayContaining([expect.objectContaining({ id: excluded })]),
    });
  }
  expect((await save(required)).status).toBe(400);
  expect((await save(unassigned)).status).toBe(200);
  expect(await snapshot()).toBeUndefined();
  expect((await source.loadRunModels("copilot")).evaluationSampleRate).toBe(0.25);
  expect((await save(assigned)).status).toBe(200);
  const first = await snapshot();
  expect(first).toEqual({ modelId: speech, connectionId, connectionVersion: 1, name: "speech" });
  expect(await list()).toMatchObject({ scenes: assigned });
  const rows = () =>
    h.db
      .select()
      .from(schema.agentModelAssignments)
      .where(eq(schema.agentModelAssignments.slot, "attachmentTranscription"));
  expect(await rows()).toEqual([
    {
      slot: "attachmentTranscription",
      modelId: speech,
      fallbackModelIds: [],
      attemptTimeoutMs: null,
      api: null,
      reasoningEffort: null,
      samplePercent: null,
    },
  ]);
  for (const invalid of [id, stale, disabled, crypto.randomUUID()]) {
    expect(
      (
        await save({
          ...required,
          chat: { ...choice, api: "responses" },
          attachmentTranscriptionModelId: invalid,
        })
      ).status,
    ).toBe(400);
  }
  expect((await save({ ...assigned, chat: { ...choice, modelId: speech } })).status).toBe(400);
  expect(await list()).toMatchObject({ scenes: assigned });
  const edit = (modelId: string, enabled: boolean, type = "asr") =>
    admin.json(path + "/" + modelId, "PUT", {
      ...model,
      name: "speech",
      connectionId,
      enabled,
      type,
    });
  expect((await edit(speech, false)).status).toBe(409);
  expect((await edit(speech, true, "llm")).status).toBe(409);
  expect((await admin.json(path + "/" + speech, "DELETE")).status).toBe(409);
  expect((await save(reassigned)).status).toBe(200);
  expect(await rows()).toMatchObject([{ modelId: replacement }]);
  expect(await snapshot()).toEqual({
    modelId: replacement,
    connectionId,
    connectionVersion: 1,
    name: "other",
  });
  expect(first?.modelId).toBe(speech);
  const editConnection = (apiKey?: string) =>
    admin.json(`${path}/connections/${connectionId}`, "PUT", {
      name: "New title",
      provider: "custom",
      baseUrl: "http://" + host + "/v1",
      accountId: "",
      gatewayId: "",
      apiKey,
    });
  expect((await editConnection()).status).toBe(200);
  expect((await snapshot())?.connectionVersion).toBe(1);
  expect((await editConnection("updated-secret")).status).toBe(200);
  expect((await snapshot())?.connectionVersion).toBe(2);
  expect(JSON.stringify(await (await admin.request(path)).json())).not.toContain(
    "connectionVersion",
  );
  expect((await admin.json(path + "/" + speech, "DELETE")).status).toBe(200);
  expect((await save(unassigned)).status).toBe(200);
  expect(await rows()).toEqual([]);
  expect(await list()).toMatchObject({ scenes: unassigned });
  expect(await snapshot()).toBeUndefined();
  expect((await admin.json(path + "/" + replacement, "DELETE")).status).toBe(200);
  const audits = await h.db
    .select()
    .from(schema.sysAuditLogs)
    .where(eq(schema.sysAuditLogs.path, scenesPath));
  for (const [before, after] of [
    [unassigned, assigned],
    [assigned, reassigned],
    [reassigned, unassigned],
  ]) {
    expect(audits).toContainEqual(
      expect.objectContaining({
        action: "agent:setting:update",
        payload: { before, after, meta: { operation: "scenes" } },
      }),
    );
  }
  expect(JSON.stringify(audits)).not.toContain("speech-secret");

  const concurrent = await add("speech", "asr");
  const update = {
    ...required,
    chat: { ...choice, api: "responses" },
    attachmentTranscriptionModelId: concurrent,
  };
  const [saved, deactivated] = await Promise.all([save(update), edit(concurrent, false)]);
  expect([
    [200, 409],
    [400, 200],
  ]).toContainEqual([saved.status, deactivated.status]);
  expect(await list()).toMatchObject({ scenes: saved.ok ? update : unassigned });
});

it("allows chat-only Model Assignments, rejects partial memory configs, and streams with rule evaluations and feedback", async ({
  onTestFinished,
}) => {
  const requests: { model: string; url?: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part: string) => {
      body += part;
    });
    req.on("end", () => {
      const { model, stream } = JSON.parse(body);
      requests.push({ model, url: req.url });
      const result = {
        id: "chatcmpl_1",
        model,
        created: 1,
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      const content = "Reply from " + model;
      if (stream) {
        res.setHeader("content-type", "text/event-stream");
        res.end(
          "data: " +
            JSON.stringify({
              ...result,
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
            }) +
            "\n\ndata: [DONE]\n\n",
        );
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          ...result,
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => server[Symbol.asyncDispose]());
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const scores: { name: string; value: number }[] = [];
  const h = await createApiTestHarness({
    seed: true,
    agent: {
      publishScore: async (score) => {
        scores.push({ name: score.name, value: score.value });
      },
    },
    modelAllowedHosts: [host],
  });
  onTestFinished(() => h.dispose());
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  const admin = await h.signIn("admin", "Admin123!");
  const path = "/api/agents/models";
  const save = (body: unknown) => admin.json(scenesPath, "PUT", body);
  const list = async () => (await admin.request(scenesPath)).json();
  const assignmentSlots = async () =>
    (
      await h.db
        .select({ slot: schema.agentModelAssignments.slot })
        .from(schema.agentModelAssignments)
        .orderBy(schema.agentModelAssignments.slot)
    ).map((row) => row.slot);

  const created = await admin.json(path, "POST", {
    name: "chat-only",
    type: "llm",
    enabled: true,
    displayName: "Chat Only",
    supportsVision: true,
    connection: {
      name: "Primary",
      provider: "custom",
      baseUrl: "http://" + host + "/v1",
      accountId: "",
      gatewayId: "",
      apiKey: "super-secret-key",
    },
  });
  expect(created.status).toBe(201);
  const { id: chatId, connectionId } = (await created.json()) as {
    id: string;
    connectionId: string;
  };
  async function add(name: string, type: string, enabled = true, extra?: Record<string, unknown>) {
    const res = await admin.json(path, "POST", {
      name,
      type,
      enabled,
      displayName: "",
      connectionId,
      ...extra,
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }
  const embedId = await add("embed-only", "embedding");
  const evalId = await add("judge-only", "llm");
  const speechId = await add("asr-only", "asr");
  const disabledId = await add("disabled-llm", "llm", false);
  const anthropicCreated = await admin.json(path, "POST", {
    name: "claude-sonnet-5-5",
    type: "llm",
    enabled: true,
    displayName: "Claude",
    connection: {
      name: "Anthropic",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      accountId: "",
      gatewayId: "",
      apiKey: "anthropic-secret",
    },
  });
  expect(anthropicCreated.status).toBe(201);
  const openaiCreated = await admin.json(path, "POST", {
    name: "gpt-6-luna",
    type: "llm",
    enabled: true,
    displayName: "GPT 6 Luna",
    connection: {
      name: "OpenAI",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      accountId: "",
      gatewayId: "",
      apiKey: "openai-secret",
    },
  });
  expect(openaiCreated.status).toBe(201);
  const openaiId = ((await openaiCreated.json()) as { id: string }).id;

  const caps = () => admin.request("/api/agents/copilot/capabilities");
  const initialCaps = await caps();
  expect(initialCaps.status).toBe(200);
  const initialCapsJson = (await initialCaps.json()) as Record<string, unknown>;
  expect(initialCapsJson).toMatchObject({
    chatReady: false,
    defaultChat: null,
    memoryEnabled: false,
    transcriptionEnabled: false,
  });
  const leaked = JSON.stringify(initialCapsJson);
  for (const secret of [
    "super-secret-key",
    "anthropic-secret",
    "openai-secret",
    connectionId,
    host,
    "api.openai.com",
    "accountId",
    "gatewayId",
    "baseUrl",
    "connectionId",
    "provider",
    "disabled-llm",
    "embed-only",
    "asr-only",
    '"debug"',
  ]) {
    expect(leaked).not.toContain(secret);
  }
  expect(initialCapsJson.models).toEqual([
    expect.objectContaining({
      id: evalId,
      name: "judge-only",
      displayName: "",
      supportsVision: false,
    }),
    expect.objectContaining({
      id: chatId,
      name: "chat-only",
      displayName: "Chat Only",
      supportsVision: true,
    }),
    expect.objectContaining({ name: "claude-sonnet-5-5" }),
    expect.objectContaining({
      id: openaiId,
      name: "gpt-6-luna",
      displayName: "GPT 6 Luna",
      supportsVision: false,
    }),
  ]);

  const chatChoice = { modelId: chatId, api: "chat-completions", reasoningEffort: null } as const;
  const chatOnly = {
    chat: chatChoice,
    memory: null,
    evaluation: null,
    attachmentTranscriptionModelId: null,
  };

  const anthropicId = ((await anthropicCreated.json()) as { id: string }).id;
  const gemini = await admin.json(path, "POST", {
    name: "gemini-2.5-flash",
    type: "llm",
    enabled: true,
    displayName: "Gemini",
    connection: {
      name: "Gemini",
      provider: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      accountId: "",
      gatewayId: "",
      apiKey: "gemini-secret",
    },
  });
  const geminiId = ((await gemini.json()) as { id: string }).id;
  const primary = {
    modelId: anthropicId,
    api: "anthropic",
    reasoningEffort: null,
    fallbackModelIds: [geminiId, evalId],
    attemptTimeoutMs: 1500,
  };
  const native = {
    ...chatOnly,
    chat: primary,
    memory: { ...primary, embeddingModelId: embedId },
    evaluation: { ...chatChoice, api: "gemini", modelId: geminiId, samplePercent: 10 },
  };
  expect((await save(native)).status).toBe(200);
  expect(await list()).toMatchObject({ scenes: native });
  expect((await admin.json(path + "/" + evalId, "DELETE")).status).toBe(409);
  expect(
    (
      await admin.json(path + "/" + evalId, "PUT", {
        type: "llm",
        name: "judge-only",
        displayName: "",
        enabled: false,
        connectionId,
      })
    ).status,
  ).toBe(409);
  for (const change of [
    { api: "responses" },
    { api: "gemini" },
    { modelId: chatId },
    { attemptTimeoutMs: 0 },
    ...[[anthropicId], [evalId, evalId], [disabledId], [embedId], [crypto.randomUUID()]].map(
      (fallbackModelIds) => ({ fallbackModelIds }),
    ),
  ]) {
    expect((await save({ ...native, chat: { ...primary, ...change } })).status).toBe(400);
  }
  // Partial memory configs and missing optional keys must return 400.
  for (const invalid of [
    { ...chatOnly, memory: { ...chatChoice } },
    { ...chatOnly, memory: { ...chatChoice, embeddingModelId: null } },
    { ...chatOnly, memory: { embeddingModelId: embedId } },
    {
      ...chatOnly,
      memory: { modelId: null, api: null, reasoningEffort: null, embeddingModelId: embedId },
    },
    { chat: chatChoice, evaluation: null, attachmentTranscriptionModelId: null },
    { chat: chatChoice, memory: null, attachmentTranscriptionModelId: null },
    { ...chatOnly, evaluation: { ...chatChoice } },
  ]) {
    expect((await save(invalid)).status).toBe(400);
  }

  expect((await save(chatOnly)).status).toBe(200);
  expect(await assignmentSlots()).toEqual(["chat"]);
  expect(await list()).toMatchObject({ scenes: chatOnly });
  expect(await (await caps()).json()).toMatchObject({
    chatReady: true,
    defaultChat: { modelId: chatId, reasoningEffort: null },
    memoryEnabled: false,
    transcriptionEnabled: false,
  });

  // Multi-turn streaming chat works with only chat configured.
  const turn1 = await admin.json(
    "/api/agents/copilot/chat",
    "POST",
    agentTurn("chat-only-thread", "run-1"),
  );
  expect(turn1.status).toBe(200);
  expect(await turn1.text()).toContain("Reply from chat-only");
  const turn2 = await admin.json(
    "/api/agents/copilot/chat",
    "POST",
    agentTurn("chat-only-thread", "run-2"),
  );
  expect(turn2.status).toBe(200);
  expect(await turn2.text()).toContain("Reply from chat-only");
  expect(requests.every((r) => r.model === "chat-only")).toBe(true);

  const feedback = await admin.json("/api/agents/copilot/feedback", "POST", {
    threadId: "chat-only-thread",
    runId: "run-2",
    rating: "up",
  });
  expect(feedback.status).toBe(202);
  await vi.waitFor(
    () => {
      expect(scores.some((s) => s.name === "runtime_guard_pass")).toBe(true);
      expect(scores.some((s) => s.name === "feedback" && s.value === 1)).toBe(true);
    },
    { timeout: 10000 },
  );
  expect(requests.some((r) => r.model === "judge-only" || r.model === "embed-only")).toBe(false);

  const source = createAgentModelSource(h, [host]);
  const runModels = await source.loadRunModels("copilot");
  expect(runModels.memoryModels).toBeUndefined();
  expect(runModels.evaluationSampleRate).toBe(0);

  // Enabling optional slots updates capabilities and keeps 409 deletion/disable protection.
  const allOn = {
    chat: chatChoice,
    memory: { ...chatChoice, embeddingModelId: embedId },
    evaluation: {
      modelId: evalId,
      api: "chat-completions",
      reasoningEffort: null,
      samplePercent: 50,
    },
    attachmentTranscriptionModelId: speechId,
  };
  expect((await save(allOn)).status).toBe(200);
  expect(await assignmentSlots()).toEqual([
    "attachmentTranscription",
    "chat",
    "evaluation",
    "memory",
    "memoryEmbedding",
  ]);
  expect(await (await caps()).json()).toMatchObject({
    chatReady: true,
    memoryEnabled: true,
    transcriptionEnabled: true,
  });
  await h.db
    .update(schema.agentModelAssignments)
    .set({ reasoningEffort: "high" })
    .where(eq(schema.agentModelAssignments.slot, "memory"));
  expect(await (await caps()).json()).toMatchObject({ chatReady: true, memoryEnabled: false });
  expect((await source.loadRunModels("copilot")).memoryModels).toBeUndefined();
  const invalidMemory = await admin.json(
    "/api/agents/copilot/chat",
    "POST",
    agentTurn("invalid-memory-thread", "invalid-memory-run"),
  );
  expect(invalidMemory.status).toBe(200);
  expect(await invalidMemory.text()).toContain("Reply from chat-only");
  expect((await save(allOn)).status).toBe(200);
  for (const inUseId of [embedId, evalId, speechId]) {
    expect((await admin.json(path + "/" + inUseId, "DELETE")).status).toBe(409);
  }
  expect(
    (
      await admin.json(path + "/" + embedId, "PUT", {
        name: "embed-only",
        type: "embedding",
        enabled: false,
        displayName: "",
        connectionId,
      })
    ).status,
  ).toBe(409);
  expect((await admin.json(path + "/" + disabledId, "DELETE")).status).toBe(200);

  // Turning memory & evaluation off removes memory, memoryEmbedding, and evaluation atomically.
  expect((await save(chatOnly)).status).toBe(200);
  expect(await assignmentSlots()).toEqual(["chat"]);
  expect(await (await caps()).json()).toMatchObject({
    chatReady: true,
    memoryEnabled: false,
    transcriptionEnabled: false,
  });
  for (const clearedId of [embedId, evalId, speechId]) {
    expect((await admin.json(path + "/" + clearedId, "DELETE")).status).toBe(200);
  }
});

it("protects agent capabilities with agent:chat Permission and blocks Impersonation", async ({
  onTestFinished,
}) => {
  const h = await createApiTestHarness({ seed: true, agent: {} });
  onTestFinished(() => h.dispose());
  const admin = await h.signIn("admin", "Admin123!");
  expect((await h.app.request("/api/agents/copilot/capabilities")).status).toBe(401);
  const user = await h.createUser({
    username: "cap_viewer",
    name: "Capability viewer",
    password: "Password123!",
    email: "cap_viewer@example.test",
    deptId: h.seeded!.rootDepartment.id,
  });
  const viewer = await h.signIn("cap_viewer", "Password123!");
  expect((await viewer.request("/api/agents/copilot/capabilities")).status).toBe(403);
  const imp = await admin.json(`/api/users/${user.id}/impersonate`, "POST");
  expect(imp.status).toBe(200);
  const impersonated = createTestSession(h.app, imp.headers.getSetCookie());
  const res = await impersonated.request("/api/agents/copilot/capabilities");
  expect(res.status).toBe(403);
  expect(await res.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
});
