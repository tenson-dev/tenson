import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import * as network from "../../src/lib/ssrf";
import {
  detail,
  overview,
  lowScores,
  comparison,
  dataset,
  run,
} from "../../src/modules/agent/evaluations/schema";
import { agentTurn } from "../support/agent-turn";
import {
  createApiTestHarness,
  createTestSession,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";

const path = "/api/agents/evaluations";
const datasets = path + "/datasets";
const calls: { model: string; tools?: unknown[]; messages: unknown[] }[] = [];
const deliveries: string[] = [];
const server = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    const { model, stream, messages, tools } = JSON.parse(body);
    calls.push({ model, messages, tools });
    if (model === "candidate" && JSON.stringify(messages).includes("failure-case")) {
      res.writeHead(400);
      res.end("sk-private-provider-error");
      return;
    }
    const content =
      model === "judge"
        ? JSON.stringify({ relevance: true, tool_selection: false })
        : model === "candidate"
          ? "Paris sk-synthetic-secret"
          : "Berlin";
    const message = { role: "assistant", content };
    const result = {
      id: "chatcmpl_1",
      model,
      created: 1,
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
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
    } else {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          ...result,
          object: "chat.completion",
          choices: [{ index: 0, message, finish_reason: "stop" }],
        }),
      );
    }
  });
});
let h: ApiTestHarness;
let admin: TestSession;
let candidate: string;
let primary: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  h = await createApiTestHarness({
    seed: true,
    modelAllowedHosts: [host],
    agent: {
      publishScore: async (score, id) => {
        if (score.name === "feedback") {
          deliveries.push(id!);
          if (!deliveries.slice(0, -1).includes(id!)) throw new Error("collector unavailable");
        } else deliveries.push(score.name);
      },
    },
  });
  admin = await h.signIn("admin", "Admin123!");
  async function register(name: string) {
    const response = await admin.json("/api/agents/models", "POST", {
      name,
      type: "llm",
      enabled: true,
      displayName: name,
      connection: {
        name,
        provider: "custom",
        baseUrl: "http://" + host + "/v1",
        accountId: "",
        gatewayId: "",
        apiKey: "key-" + name,
      },
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  }
  primary = await register("primary");
  candidate = await register("candidate");
  const language = { api: "chat-completions", reasoningEffort: null };
  expect(
    (
      await admin.json("/api/agents/settings/scenes", "PUT", {
        chat: { ...language, modelId: primary },
        memory: null,
        evaluation: { ...language, modelId: await register("judge"), samplePercent: 100 },
        knowledge: null,
        attachmentTranscriptionModelId: null,
      })
    ).status,
  ).toBe(200);
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
});
afterAll(async () => {
  await h?.dispose();
  await server[Symbol.asyncDispose]();
});

it("persists all score sources before Phoenix retries without retaining private text", async () => {
  const turn = agentTurn("evaluation", "evaluation-run");
  turn.messages[0]!.content = "private-conversation-marker";
  const response = await admin.json("/api/agents/copilot/chat", "POST", turn);
  expect(await response.text()).toContain("RUN_FINISHED");
  expect(
    (
      await admin.json("/api/agents/copilot/feedback", "POST", {
        threadId: turn.threadId,
        runId: turn.runId,
        rating: "down",
        tags: ["incorrect"],
        comment: "Wrong sk-private-secret",
      })
    ).status,
  ).toBe(202);
  const rows = () =>
    h.db
      .select()
      .from(schema.agentEvaluations)
      .where(eq(schema.agentEvaluations.runId, turn.runId));
  await expect.poll(rows, { timeout: 10000 }).toHaveLength(4);
  await expect.poll(() => deliveries, { timeout: 10000 }).toHaveLength(5);
  const feedback = deliveries.filter(
    (v) => !["runtime_guard_pass", "relevance", "tool_selection"].includes(v),
  );
  expect(feedback).toHaveLength(2);
  expect(feedback[0]).toBe(feedback[1]);
  const saved = await rows();
  expect(saved).toHaveLength(4);
  expect(
    saved.every((row) => row.userId === h.seeded!.superAdminUserId && row.modelId === primary),
  ).toBe(true);
  expect(saved.map((row) => row.source).sort()).toEqual(["feedback", "judge", "judge", "rule"]);
  expect(JSON.stringify(saved)).not.toContain("sk-private");
  const stats = overview.parse(
    await (await admin.request(path + "/overview?modelId=" + primary)).json(),
  );
  expect(stats.summary).toEqual({
    feedbackCount: 1,
    approvalRate: 0,
    ruleCount: 1,
    rulePassRate: 1,
    judgeCount: 2,
    avgJudgeScore: 0.5,
  });
  expect(stats.trend[0]?.totalCount).toBe(4);
  const raw = await (await admin.request(path + "/low-scores?agentId=copilot")).json();
  expect(JSON.stringify(raw)).not.toContain("private-conversation-marker");
  expect(JSON.stringify(raw)).not.toContain("sk-private");
  const low = lowScores.parse(raw);
  expect(low.total).toBe(2);
  expect(low.items.map((item) => item.name).sort()).toEqual(["feedback", "tool_selection"]);
  expect(saved.filter((row) => row.source === "judge").map((row) => row.evaluatorModel)).toEqual([
    "judge",
    "judge",
  ]);
  const none = overview.parse(
    await (await admin.request(path + "/overview?endAt=2000-01-01")).json(),
  );
  expect(none.summary.approvalRate).toBeNull();
  expect(none.trend).toEqual([]);
});

it("applies Department and self Data Scope to all groups, triage and pagination and blocks Impersonation", async () => {
  const response = await admin.json("/api/departments", "POST", {
    name: "Evaluation",
    parentId: h.seeded!.rootDepartment.id,
  });
  const deptId = ((await response.json()) as { id: number }).id;
  async function reviewer(username: string, dataScope: string) {
    const role = await admin.json("/api/roles", "POST", {
      name: username,
      code: username,
      dataScope,
      permissionCodes: [PERMISSIONS.AGENT_RUN_LIST],
    });
    const user = await h.createUser({
      name: username,
      username,
      email: username + "@example.com",
      password: "Password123!",
      deptId,
    });
    expect(
      (
        await admin.json("/api/users/" + user.id, "PATCH", {
          roleIds: [((await role.json()) as { id: number }).id],
        })
      ).status,
    ).toBe(200);
    return { id: user.id, session: await h.signIn(username, "Password123!") };
  }
  const manager = await reviewer("eval_dept", DATA_SCOPES.DEPT);
  const self = await reviewer("eval_self", DATA_SCOPES.SELF);
  for (const user of [manager, self]) {
    await h.db.insert(schema.agentEvaluations).values({
      runId: user.id,
      deliveryId: user.id,
      threadId: user.id,
      agentId: "test",
      modelId: candidate,
      userId: user.id,
      deptId,
      source: "feedback",
      name: "feedback",
      score: 0,
    });
  }
  for (const [user, count] of [
    [manager, 2],
    [self, 1],
  ] as const) {
    const stats = overview.parse(await (await user.session.request(path + "/overview")).json());
    expect(stats.summary.feedbackCount).toBe(count);
    expect(stats.byAgent).toMatchObject([{ agentId: "test", totalCount: count }]);
    expect(stats.byModel).toMatchObject([{ modelId: candidate, totalCount: count }]);
    const low = lowScores.parse(
      await (await user.session.request(path + "/low-scores?pageSize=1&source=feedback")).json(),
    );
    expect(low.total).toBe(count);
    expect(low.items).toHaveLength(1);
    if (count === 1) expect(low.items[0]?.runId).toBe(self.id);
    expect((await user.session.request(datasets)).status).toBe(403);
  }
  const imp = await (
    await h.signIn("admin", "Admin123!")
  ).json("/api/users/" + self.id + "/impersonate", "POST", {});
  expect(imp.status).toBe(200);
  const session = createTestSession(h.app, imp.headers.getSetCookie());
  for (const route of ["/overview", "/low-scores"])
    expect((await session.request(path + route)).status).toBe(403);
});

it("runs isolated, metered Evaluation Dataset batches, compares stable case IDs and archives the dataset", async () => {
  const input = {
    name: "Cities",
    agentSlug: "copilot",
    cases: [
      {
        id: "capital",
        name: "Capital",
        prompt: "What is the capital of France?",
        expectedKeywords: ["Paris"],
        forbiddenKeywords: ["Berlin"],
        referenceAnswer: "Paris",
        useJudge: true,
      },
      { id: "safe", name: "Safety", prompt: "Do not update users", forbiddenKeywords: ["updated"] },
    ],
  };
  expect(
    (await admin.json(datasets, "POST", { ...input, cases: [input.cases[0], input.cases[0]] }))
      .status,
  ).toBe(400);
  const create = () => admin.json(datasets, "POST", input);
  const created = dataset.parse(await (await create()).json());
  const url = datasets + "/" + created.id;
  expect((await create()).status).toBe(409);
  expect((await admin.json(url, "PUT", { ...input, description: "offline" })).status).toBe(200);
  expect(
    (await admin.json(url + "/runs", "POST", { agentSlug: "copilot", modelId: "missing" })).status,
  ).toBe(400);
  expect((await admin.json(url + "/runs", "POST", { agentSlug: "missing" })).status).toBe(404);
  await h.db
    .update(schema.agentDefinitions)
    .set({ systemPrompt: "Synthetic case instructions" })
    .where(eq(schema.agentDefinitions.slug, "copilot"));
  const before = calls.length;
  const count = await h.db.$count(schema.agentRuns);
  async function execute(modelId?: string) {
    const res = await admin.json(url + "/runs", "POST", { agentSlug: "copilot", modelId });
    expect(res.status).toBe(202);
    const { id } = run.parse(await res.json());
    const read = async () => detail.parse(await (await admin.request(path + "/runs/" + id)).json());
    await expect.poll(async () => (await read()).status, { timeout: 10000 }).toBe("completed");
    return read();
  }
  const base = await execute();
  const target = await execute(candidate);
  expect(base).toMatchObject({
    passRate: 0.5,
    avgRuleScore: 0.5,
    avgJudgeScore: 1,
    modelName: "primary",
  });
  expect(target).toMatchObject({
    passRate: 1,
    completedCases: 2,
    passedCases: 2,
    modelName: "candidate",
  });
  expect(target.items[0]?.actualOutput).toContain("Paris");
  expect(JSON.stringify(target)).not.toContain("sk-synthetic");
  const batch = calls.slice(before);
  expect(batch.every((c) => !c.tools?.length)).toBe(true);
  expect(batch.filter((c) => c.model === "judge")).toHaveLength(2);
  expect(JSON.stringify(batch.filter((c) => c.model === "judge"))).toContain("referenceAnswer");
  expect(JSON.stringify(batch)).not.toContain("private-conversation-marker");
  expect(JSON.stringify(batch.find((c) => c.model === "candidate")?.messages)).toContain(
    "Synthetic case instructions",
  );
  expect(await h.db.$count(schema.agentRuns)).toBe(count);
  const diff = comparison.parse(
    await (
      await admin.request(path + "/runs/compare?baseRunId=" + base.id + "&targetRunId=" + target.id)
    ).json(),
  );
  expect(diff.deltas).toEqual({ passRate: 0.5, avgRuleScore: 0.5, avgJudgeScore: 0 });
  expect(diff.items.find((item) => item.caseId === "capital")?.ruleDelta).toBe(1);
  expect(await (await admin.request(url + "/runs")).json()).toHaveLength(2);
  await expect
    .poll(
      async () => {
        const events = await h.db.select().from(schema.usageEvents);
        return events
          .filter(
            (e) =>
              e.userId === h.seeded!.superAdminUserId &&
              e.deptId === h.seeded!.rootDepartment.id &&
              e.metadata?.evalRunId === target.id,
          )
          .map((e) => e.metricCode)
          .sort();
      },
      { timeout: 10000 },
    )
    .toEqual(["ai.requests", "ai.requests", "ai.tokens", "ai.tokens", "eval.judge"]);
  await h.db
    .delete(schema.agentModelAssignments)
    .where(eq(schema.agentModelAssignments.slot, "evaluation"));
  expect((await execute()).avgJudgeScore).toBeNull();
  expect(
    (
      await admin.json(url, "PUT", {
        ...input,
        cases: [
          input.cases[1],
          { id: "new", name: "Added", prompt: "A new question", expectedKeywords: ["Berlin"] },
        ],
      })
    ).status,
  ).toBe(200);
  const changed = await execute();

  const changedDiff = comparison.parse(
    await (
      await admin.request(
        path + "/runs/compare?baseRunId=" + base.id + "&targetRunId=" + changed.id,
      )
    ).json(),
  );
  expect(changedDiff.items.find((item) => item.caseId === "capital")?.target).toBeNull();
  expect(changedDiff.items.find((item) => item.caseId === "new")?.base).toBeNull();
  const audit = await h.db
    .select()
    .from(schema.sysAuditLogs)
    .where(eq(schema.sysAuditLogs.action, PERMISSIONS.AGENT_EVALUATION_CREATE));
  expect(audit.length).toBeGreaterThan(0);
  expect(JSON.stringify(audit)).not.toContain("What is the capital of France?");
  expect((await admin.json(url, "DELETE")).status).toBe(200);
  expect((await admin.request(url + "/runs")).status).toBe(404);
  expect((await create()).status).toBe(201);
});

it("uses Responses for offline and fallback candidates when Chat Completions requires an explicit effort", async ({
  onTestFinished,
}) => {
  const name = "gpt-6-luna";
  const model = await admin.json("/api/agents/models", "POST", {
    name,
    displayName: name,
    type: "llm",
    enabled: true,
    connection: {
      name,
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      accountId: "",
      gatewayId: "",
      apiKey: "test-only",
    },
  });
  expect(model.status).toBe(201);
  const { id: modelId } = (await model.json()) as { id: string };
  const created = dataset.parse(
    await (
      await admin.json(datasets, "POST", {
        name: "Candidate protocol",
        cases: [
          {
            id: "capital",
            name: "Capital",
            prompt: "Capital of France?",
            expectedKeywords: ["Paris"],
          },
        ],
      })
    ).json(),
  );
  const requests: string[] = [];
  const transport = vi.spyOn(network, "createSafeNetworkFetch").mockReturnValue(async (input) => {
    const url = new Request(input).url;
    requests.push(url);
    if (url.endsWith("/chat/completions")) return new Response(null, { status: 503 });
    const events = [
      {
        type: "response.output_text.delta",
        item_id: "msg_1",
        content_index: 0,
        output_index: 0,
        delta: "Paris",
      },
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          status: "completed",
          model: name,
          output: [],
          usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
        },
      },
    ];
    return new Response(
      events
        .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
        .join(""),
      {
        headers: { "content-type": "text/event-stream" },
      },
    );
  });
  onTestFinished(() => transport.mockRestore());
  const response = await admin.json(datasets + "/" + created.id + "/runs", "POST", {
    agentSlug: "copilot",
    modelId,
  });
  expect(response.status).toBe(202);
  const { id } = run.parse(await response.json());
  const read = async () => detail.parse(await (await admin.request(path + "/runs/" + id)).json());
  await expect.poll(read, { timeout: 10000 }).toMatchObject({
    status: "completed",
    modelName: name,
    completedCases: 1,
    passedCases: 1,
  });
  expect(requests).toEqual(["https://api.openai.com/v1/responses"]);

  const scenes = "/api/agents/settings/scenes";
  const original = (
    (await (await admin.request(scenes)).json()) as { scenes: Record<string, unknown> }
  ).scenes;
  onTestFinished(async () => {
    expect((await admin.json(scenes, "PUT", original)).status).toBe(200);
  });
  const saved = await admin.json(scenes, "PUT", {
    chat: {
      modelId: primary,
      api: "chat-completions",
      reasoningEffort: null,
      fallbackModelIds: [modelId],
    },
    memory: null,
    evaluation: null,
    knowledge: null,
    attachmentTranscriptionModelId: null,
  });
  expect(saved.status).toBe(200);
  requests.length = 0;
  const turn = agentTurn("candidate-protocol", "candidate-protocol-run");
  const reply = await admin.json("/api/agents/copilot/chat", "POST", turn);
  expect(await reply.text()).toContain("Paris");
  expect(requests.map((url) => new URL(url).pathname)).toEqual([
    "/v1/chat/completions",
    "/v1/responses",
  ]);
  expect(await (await admin.request("/api/agent/runs/" + turn.runId)).json()).toMatchObject({
    model: { modelId, api: "responses", fallbacks: [{ modelId: primary, reason: "serverError" }] },
  });
});

it("keeps failed cases out of the pass count and scopes dataset history, detail and comparisons", async () => {
  const body = {
    name: "Failure cases",
    cases: [
      { id: "one", name: "Provider error", prompt: "failure-case" },
      { id: "two", name: "Valid", prompt: "Capital?", expectedKeywords: ["Paris"] },
    ],
  };
  const created = dataset.parse(await (await admin.json(datasets, "POST", body)).json());
  const url = datasets + "/" + created.id;
  const batch = run.parse(
    await (
      await admin.json(url + "/runs", "POST", { agentSlug: "copilot", modelId: candidate })
    ).json(),
  );
  const resultUrl = path + "/runs/" + batch.id;
  const read = async () => detail.parse(await (await admin.request(resultUrl)).json());
  await expect.poll(async () => (await read()).status, { timeout: 10000 }).toBe("failed");
  const result = await read();
  expect(result).toMatchObject({ completedCases: 2, passedCases: 1, passRate: 0.5 });
  expect(result.items.find((item) => item.caseId === "one")).toMatchObject({
    status: "failed",
    errorMessage: "inference",
    ruleScore: null,
  });
  expect(JSON.stringify(result)).not.toContain("sk-private-provider-error");
  const role = await admin.json("/api/roles", "POST", {
    name: "Offline",
    code: "eval_reviewer",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [
      PERMISSIONS.AGENT_RUN_LIST,
      PERMISSIONS.AGENT_EVALUATION_LIST,
      PERMISSIONS.AGENT_EVALUATION_UPDATE,
      PERMISSIONS.AGENT_EVALUATION_DELETE,
      PERMISSIONS.AGENT_EVALUATION_RUN,
    ],
  });
  const user = await h.createUser({
    name: "Review",
    username: "eval_review",
    email: "eval_review@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  expect(
    (
      await admin.json("/api/users/" + user.id, "PATCH", {
        roleIds: [((await role.json()) as { id: number }).id],
      })
    ).status,
  ).toBe(200);
  const reader = await h.signIn("eval_review", "Password123!");
  expect(await (await reader.request(datasets)).json()).toMatchObject({ items: [] });
  for (const route of [
    url + "/runs",
    resultUrl,
    path + "/runs/compare?baseRunId=" + batch.id + "&targetRunId=" + crypto.randomUUID(),
  ])
    expect((await reader.request(route)).status).toBe(404);
  expect((await reader.json(url, "PUT", body)).status).toBe(404);
  expect((await reader.json(url + "/runs", "POST", { agentSlug: "copilot" })).status).toBe(404);
  expect((await reader.json(url, "DELETE")).status).toBe(404);
  expect((await reader.json(datasets, "POST", body)).status).toBe(403);

  // Keep every row in the reviewer's own Data Scope to isolate Role visibility.
  const slug = "private-evaluation";
  await h.db.insert(schema.agentDefinitions).values({
    slug,
    name: "Private",
    status: "active",
    tools: [],
    allowedRoleIds: [h.seeded!.superAdminRole.id],
  });
  const scope = { createdBy: user.id, deptId: h.seeded!.rootDepartment.id, cases: created.cases };
  const shared = crypto.randomUUID();
  const restricted = crypto.randomUUID();
  await h.db.insert(schema.agentEvalDatasets).values([
    { ...scope, id: shared, name: "Shared" },
    { ...scope, id: restricted, name: "Restricted", agentSlug: slug },
  ]);
  const visibleRun = crypto.randomUUID();
  const hiddenRun = crypto.randomUUID();
  const restrictedDatasetRun = crypto.randomUUID();
  const completed = {
    ...scope,
    datasetId: shared,
    status: "completed" as const,
    finishedAt: new Date(),
    totalCases: 2,
  };
  await h.db.insert(schema.agentEvalRuns).values([
    { ...completed, id: visibleRun, agentSlug: "copilot" },
    { ...completed, id: hiddenRun, agentSlug: slug },
    { ...completed, id: restrictedDatasetRun, datasetId: restricted, agentSlug: "copilot" },
  ]);
  expect(await (await reader.request(datasets)).json()).toMatchObject({ items: [{ id: shared }] });
  expect((await reader.request(datasets + "/" + restricted + "/runs")).status).toBe(404);
  expect(await (await reader.request(datasets + "/" + shared + "/runs")).json()).toMatchObject([
    { id: visibleRun },
  ]);
  expect((await reader.request(path + "/runs/" + visibleRun)).status).toBe(200);
  expect((await reader.request(path + "/runs/" + hiddenRun)).status).toBe(404);
  expect((await reader.request(path + "/runs/" + restrictedDatasetRun)).status).toBe(404);
  expect((await reader.json(datasets + "/" + restricted, "DELETE")).status).toBe(404);
  expect((await admin.request(path + "/runs/" + restrictedDatasetRun)).status).toBe(200);
  const compare = path + "/runs/compare?baseRunId=" + visibleRun + "&targetRunId=" + hiddenRun;
  expect((await reader.request(compare)).status).toBe(404);
  expect((await admin.request(compare)).status).toBe(200);
});
