import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { chat as invoke } from "@workspace/agent/testing";
import { schema } from "@workspace/db";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { createAgentModelSource } from "../../src/modules/agent/models/runtime";
import type { AgentModelScenes } from "../../src/modules/agent/models/schema";
import { agentTurn } from "../support/agent-turn";
import { createApiTestHarness } from "../support/harness";
import { moveModel } from "../support/model-target";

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
  async function register(name: string, type = "chat", provider = "custom") {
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
      ...(await language("extract")),
      embeddingModelId: await register("vector", "embedding"),
    },
    evaluation: { ...(await language("judge")), samplePercent: 100 },
    attachmentTranscriptionModelId: null,
  };
  const save = async () =>
    expect((await admin.json(path + "/scenes", "PUT", scenes)).status).toBe(200);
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
  const first = await chat("first");
  expect(first.status).toBe(200);
  expect(await first.text()).toContain("Hello there!");
  await vi.waitFor(() => expect(scores).toContain("relevance"), { timeout: 10000 });
  expect(requests).toEqual(
    expect.arrayContaining(
      ["chat", "extract", "vector", "judge"].map((model) =>
        expect.objectContaining({
          model,
          authorization: "Bearer key-" + model,
          url: model === "vector" ? "/v1/embeddings" : "/v1/chat/completions",
        }),
      ),
    ),
  );
  expect(await (await admin.request("/api/agents/memories")).json()).toMatchObject([
    { text: "I like coffee" },
  ]);
  expect(requests.every((r) => r.effort === undefined)).toBe(true);
  const pinned = await source.loadRunModels("copilot");
  const original = scenes.chat.modelId;
  scenes.chat = {
    modelId: await register("gpt-oss:20b", "chat", "ollama"),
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
  expect(reembedded[0]).toBe("I like coffee");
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
  const list = async () => (await admin.request(path)).json();
  const save = (body: unknown) => admin.json(path + "/scenes", "PUT", body);
  const model = { type: "chat", name: "chat", displayName: "", enabled: true };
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
    sceneModelIds: expect.arrayContaining([speech, replacement]),
  });
  for (const excluded of [stale, disabled]) {
    expect(await list()).toMatchObject({ sceneModelIds: expect.not.arrayContaining([excluded]) });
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
  expect((await edit(speech, true, "chat")).status).toBe(409);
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
  expect(JSON.stringify(await list())).not.toContain("connectionVersion");
  expect((await admin.json(path + "/" + speech, "DELETE")).status).toBe(200);
  expect((await save(unassigned)).status).toBe(200);
  expect(await rows()).toEqual([]);
  expect(await list()).toMatchObject({ scenes: unassigned });
  expect(await snapshot()).toBeUndefined();
  expect((await admin.json(path + "/" + replacement, "DELETE")).status).toBe(200);
  const audits = await h.db
    .select()
    .from(schema.sysAuditLogs)
    .where(eq(schema.sysAuditLogs.path, path + "/scenes"));
  for (const [before, after] of [
    [unassigned, assigned],
    [assigned, reassigned],
    [reassigned, unassigned],
  ]) {
    expect(audits).toContainEqual(
      expect.objectContaining({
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
