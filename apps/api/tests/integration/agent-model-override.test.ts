import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { schema } from "@tenson/db";
import { allowSessionModelOverrideSetting } from "@tenson/shared/settings";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { agentTurn } from "../support/agent-turn";
import { createApiTestHarness, createTestSession } from "../support/harness";

it("supports policy-gated session model and reasoning effort overrides with strict validation and run tracking", async ({
  onTestFinished,
}) => {
  const requests: { model: string; url?: string; effort?: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part: string) => {
      body += part;
    });
    req.on("end", () => {
      const { model, reasoning_effort, reasoning } = JSON.parse(body) as {
        model: string;
        reasoning_effort?: string;
        reasoning?: { effort?: string };
      };
      requests.push({
        model,
        url: req.url,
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
            delta: `Reply from ${model}`,
          },
          {
            type: "response.completed",
            response: {
              id: "resp_1",
              status: "completed",
              model,
              output: [],
              usage: { input_tokens: 4, output_tokens: 6, total_tokens: 10 },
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
      res.setHeader("content-type", "text/event-stream");
      const chunk = {
        id: "chatcmpl_1",
        model,
        created: 1,
        choices: [{ index: 0, delta: { content: `Reply from ${model}` }, finish_reason: "stop" }],
        usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
      };
      res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const baseUrl = `http://${host}/v1`;

  const h = await createApiTestHarness({
    seed: true,
    modelAllowedHosts: [host],
    ollamaBaseUrl: `http://${host}`,
  });
  onTestFinished(() => h.dispose());
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));

  const admin = await h.signIn("admin", "Admin123!");
  const user = await h.createUser({
    username: "override_target",
    name: "Override target",
    password: "Password123!",
    email: "override_target@example.test",
    deptId: h.seeded!.rootDepartment.id,
  });

  const createModel = async (
    body: Record<string, unknown>,
  ): Promise<{ id: string; connectionId: string }> => {
    const res = await admin.json("/api/agents/models", "POST", body);
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; connectionId: string };
  };

  const defaultModel = await createModel({
    name: "default-chat",
    displayName: "Default Chat",
    type: "llm",
    enabled: true,
    connection: {
      name: "Local Custom",
      provider: "custom",
      baseUrl,
      accountId: "",
      gatewayId: "",
      apiKey: "secret-key-1",
    },
  });
  const customConnectionId = defaultModel.connectionId;

  // Ollama local models use the real reasoning catalog without redirecting vendor credentials.
  const reasoningModel = await createModel({
    name: "gpt-oss:20b",
    displayName: "GPT OSS 20B",
    inputPricePerMillion: 250000,
    outputPricePerMillion: 1500000,
    type: "llm",
    enabled: true,
    connection: {
      name: "Local Ollama",
      provider: "ollama",
      baseUrl,
      accountId: "",
      gatewayId: "",
    },
  });
  const ollamaConnectionId = reasoningModel.connectionId;

  // qwen3.8:27b supports chat-completions [none, low, medium, xhigh] and responses [none, low, medium]
  const qwenModel = await createModel({
    name: "qwen3.8:27b",
    displayName: "Qwen 3.8 27B",
    type: "llm",
    enabled: true,
    connectionId: ollamaConnectionId,
  });

  const disabledModel = await createModel({
    name: "disabled-chat",
    displayName: "Disabled Chat",
    type: "llm",
    enabled: false,
    connectionId: customConnectionId,
  });
  const embedModel = await createModel({
    name: "embed-only",
    displayName: "Embed Only",
    type: "embedding",
    enabled: true,
    connectionId: customConnectionId,
  });
  const openaiToolConstrainedModel = await createModel({
    name: "gpt-6-luna",
    displayName: "GPT 6 Luna",
    type: "llm",
    enabled: true,
    connection: {
      name: "OpenAI",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      accountId: "",
      gatewayId: "",
      apiKey: "openai-secret",
    },
  });
  const anthropicModel = await createModel({
    name: "claude-sonnet-5-5",
    displayName: "Claude Sonnet",
    type: "llm",
    enabled: true,
    connection: {
      name: "Anthropic",
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      accountId: "",
      gatewayId: "",
      apiKey: "anthropic-secret",
    },
  });

  const saveScenes = (api: "responses" | "chat-completions") =>
    admin.json("/api/agents/settings/scenes", "PUT", {
      chat: { modelId: defaultModel.id, api, reasoningEffort: null },
      memory: null,
      evaluation: null,
      knowledge: null,
      attachmentTranscriptionModelId: null,
    });
  expect((await saveScenes("responses")).status).toBe(200);

  const caps = async () =>
    (await (await admin.request("/api/agents/copilot/capabilities")).json()) as Record<
      string,
      unknown
    >;

  expect(await caps()).toMatchObject({
    chatReady: true,
    allowSessionModelOverride: true,
    defaultChat: {
      modelId: defaultModel.id,
      api: "responses",
      reasoningEffort: null,
    },
  });

  expect((await caps()).models).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: openaiToolConstrainedModel.id,
        reasoningEfforts: {
          levels: ["none", "low", "medium", "high", "xhigh", "max"],
          required: false,
        },
      }),
      expect.objectContaining({
        id: qwenModel.id,
        reasoningEfforts: { levels: ["none", "low", "medium"], required: false },
      }),
    ]),
  );

  // 1. Valid override to reasoningModel with explicit reasoningEffort.
  const validRes = await admin.json("/api/agents/copilot/chat", "POST", {
    ...agentTurn("override-thread-1", "override-run-1"),
    forwardedProps: {
      modelId: reasoningModel.id,
      reasoningEffort: "high",
    },
  });
  expect(validRes.status).toBe(200);
  expect(await validRes.text()).toContain("Reply from gpt-oss:20b");
  expect(requests.at(-1)).toMatchObject({
    model: "gpt-oss:20b",
    url: "/v1/responses",
    effort: "high",
  });

  const [run1] = await h.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.runId, "override-run-1"));
  expect(run1?.details).toMatchObject({
    modelId: reasoningModel.id,
    modelName: "gpt-oss:20b",
    reasoningEffort: "high",
    modelOverridden: true,
  });

  // Metering records both requests and tokens with the overridden model metadata.
  await vi.waitFor(
    async () => {
      const usageRows = await h.db.select().from(schema.usageEvents);
      expect(
        usageRows.some(
          (r) =>
            r.metricCode === "ai.requests" &&
            r.metadata?.modelId === reasoningModel.id &&
            r.metadata?.modelOverridden === true,
        ),
      ).toBe(true);
      expect(
        usageRows.some(
          (r) =>
            r.metricCode === "ai.tokens" &&
            r.quantity >= 10n &&
            r.estimatedCostMicroUsd === 10n &&
            r.metadata?.inputPricePerMillion === 250000 &&
            r.metadata?.modelId === reasoningModel.id &&
            r.metadata?.reasoningEffort === "high",
        ),
      ).toBe(true);
    },
    { timeout: 10000 },
  );

  // 2. Invalid overrides return 400 and never call upstream or create runs.
  const callsBeforeInvalid = requests.length;
  const invalidCases = [
    { modelId: "00000000-0000-4000-8000-000000000000" },
    { modelId: disabledModel.id },
    { modelId: embedModel.id },
    { modelId: anthropicModel.id, reasoningEffort: "none" },
    { modelId: defaultModel.id, reasoningEffort: "high" },
    { modelId: reasoningModel.id, reasoningEffort: "minimal" },
    // qwen3.8:27b does NOT support "xhigh" on responses, only on chat-completions
    { modelId: qwenModel.id, reasoningEffort: "xhigh" },
    { modelId: "not-a-uuid" },
    { modelId: reasoningModel.id, api: "responses" },
  ];
  for (const [index, forwardedProps] of invalidCases.entries()) {
    const res = await admin.json("/api/agents/copilot/chat", "POST", {
      ...agentTurn(`bad-override-${index}`, `bad-override-run-${index}`),
      forwardedProps,
    });
    expect(res.status).toBe(400);
  }
  expect(requests.length).toBe(callsBeforeInvalid);

  // 3. Switch default chat protocol to chat-completions:
  //    - qwen3.8:27b accepts "xhigh" via chat-completions.
  //    - gpt-6-luna requires explicit "none" with tools (missing or "high" rejected with 400).
  expect((await saveScenes("chat-completions")).status).toBe(200);
  expect((await caps()).models).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: openaiToolConstrainedModel.id,
        reasoningEfforts: { levels: ["none"], required: true },
      }),
      expect.objectContaining({
        id: qwenModel.id,
        reasoningEfforts: { levels: ["none", "low", "medium", "xhigh"], required: false },
      }),
    ]),
  );

  const qwenRes = await admin.json("/api/agents/copilot/chat", "POST", {
    ...agentTurn("override-thread-qwen", "override-run-qwen"),
    forwardedProps: { modelId: qwenModel.id, reasoningEffort: "xhigh" },
  });
  expect(qwenRes.status).toBe(200);
  expect(await qwenRes.text()).toContain("Reply from qwen3.8:27b");
  expect(requests.at(-1)).toMatchObject({
    model: "qwen3.8:27b",
    url: "/v1/chat/completions",
    effort: "xhigh",
  });

  const callsBeforeToolGuard = requests.length;
  const missingEffort = await admin.json("/api/agents/copilot/chat", "POST", {
    ...agentTurn("override-thread-tools-1", "override-run-tools-1"),
    forwardedProps: { modelId: openaiToolConstrainedModel.id },
  });
  expect(missingEffort.status).toBe(400);
  const wrongEffort = await admin.json("/api/agents/copilot/chat", "POST", {
    ...agentTurn("override-thread-tools-2", "override-run-tools-2"),
    forwardedProps: { modelId: openaiToolConstrainedModel.id, reasoningEffort: "high" },
  });
  expect(wrongEffort.status).toBe(400);
  expect(requests.length).toBe(callsBeforeToolGuard);

  // 4. Turn policy OFF via System Setting: capabilities flips, override returns 403, default still runs.
  const disablePolicy = await admin.json("/api/agents/settings/agent", "PATCH", {
    [allowSessionModelOverrideSetting.key]: false,
  });
  expect(disablePolicy.status).toBe(200);
  expect(await caps()).toMatchObject({ allowSessionModelOverride: false });

  const callsBeforeBlocked = requests.length;
  const blocked = await admin.json("/api/agents/copilot/chat", "POST", {
    ...agentTurn("blocked-override", "blocked-override-run"),
    forwardedProps: { modelId: defaultModel.id },
  });
  expect(blocked.status).toBe(403);
  expect(await blocked.json()).toMatchObject({
    code: "FORBIDDEN",
    reasonCode: "MODEL_OVERRIDE_DISABLED",
  });
  expect(requests.length).toBe(callsBeforeBlocked);

  const plainTurn = await admin.json(
    "/api/agents/copilot/chat",
    "POST",
    agentTurn("plain-thread", "plain-run"),
  );
  expect(plainTurn.status).toBe(200);
  expect(await plainTurn.text()).toContain("Reply from default-chat");
  const [plainRun] = await h.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.runId, "plain-run"));
  expect(plainRun?.details).toMatchObject({
    modelId: defaultModel.id,
    modelName: "default-chat",
    reasoningEffort: null,
  });
  expect(plainRun?.details).not.toHaveProperty("modelOverridden");

  const modelConfig = { modelId: reasoningModel.id, api: "responses", reasoningEffort: "high" };
  const definition = {
    slug: "expert",
    name: "Expert",
    description: "",
    systemPrompt: "",
    status: "active",
    modelConfig,
    tools: [],
    skillIds: [],
    mcpServerIds: [],
    knowledgeBaseIds: [],
    departmentAuditSkill: false,
    delegateAgentSlugs: [],
    maxDelegationDepth: 2,
    maxDelegationsPerRun: 5,
    allowedRoleIds: [],
  };
  expect((await admin.json("/api/agents/definitions", "POST", definition)).status).toBe(201);
  expect(await (await admin.request("/api/agents/expert/capabilities")).json()).toMatchObject({
    defaultChat: modelConfig,
    allowSessionModelOverride: false,
  });
  const expert = await admin.json(
    "/api/agents/expert/chat",
    "POST",
    agentTurn("expert-thread", "expert-run"),
  );
  expect(await expert.text()).toContain("Reply from gpt-oss:20b");
  expect(requests.at(-1)).toMatchObject({ url: "/v1/responses", effort: "high" });
  expect(
    (await admin.request(`/api/agents/models/${reasoningModel.id}`, { method: "DELETE" })).status,
  ).toBe(409);
  expect(await caps()).toMatchObject({ defaultChat: { modelId: defaultModel.id } });

  const expertPath = "/api/agents/definitions/expert";
  const { slug: _slug, ...settings } = definition;
  expect((await admin.json(expertPath, "PUT", { ...settings, modelConfig: null })).status).toBe(
    200,
  );
  expect((await admin.json(expertPath, "PUT", { ...settings, mode: "draft" })).status).toBe(200);
  const removeModel = () =>
    admin.request("/api/agents/models/" + reasoningModel.id, { method: "DELETE" });
  expect((await removeModel()).status).toBe(409);
  expect((await admin.json(expertPath + "/draft", "DELETE")).status).toBe(200);
  expect((await removeModel()).status).toBe(200);
  expect(await (await admin.request(expertPath + "/versions/1")).json()).toMatchObject({
    config: {
      modelName: "gpt-oss:20b",
      bindingSnapshots: { models: { [reasoningModel.id]: "GPT OSS 20B" } },
    },
  });
  expect((await admin.json(expertPath + "/rollback", "POST", { versionNumber: 1 })).status).toBe(
    409,
  );

  // 5. Impersonation session is blocked from chat overrides.
  const imp = await admin.json(`/api/users/${user.id}/impersonate`, "POST");
  expect(imp.status).toBe(200);
  const impersonated = createTestSession(h.app, imp.headers.getSetCookie());
  const impRes = await impersonated.json("/api/agents/copilot/chat", "POST", {
    ...agentTurn("imp-thread", "imp-run"),
    forwardedProps: { modelId: reasoningModel.id },
  });
  expect(impRes.status).toBe(403);
  expect(await impRes.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });

  // 6. Corrupted strict-db setting fails closed with 503.
  await h.db
    .update(schema.sysConfigs)
    .set({ configValue: "invalid-bool" })
    .where(eq(schema.sysConfigs.configKey, allowSessionModelOverrideSetting.key));
  expect((await admin.request("/api/agents/copilot/capabilities")).status).toBe(503);
  const corruptRes = await admin.json("/api/agents/copilot/chat", "POST", {
    ...agentTurn("corrupt-thread", "corrupt-run"),
    forwardedProps: { modelId: reasoningModel.id },
  });
  expect(corruptRes.status).toBe(503);
});
