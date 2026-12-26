import { setTimeout as wait } from "node:timers/promises";

import { extract, summarize } from "@tenson/agent/activities";
import { createAgentMemory, type AgentScore } from "@tenson/agent/server";
import { chat, fakeText, fakeMemoryModels } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { createParser } from "eventsource-parser";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAppWithRuntime } from "../../src/app";
import { parseWorkerEnv } from "../../src/env";
import { createBullMQQueue, createQueueRegistry, QUEUE_NAMES } from "../../src/lib/infra/bullmq";
import { logger } from "../../src/lib/infra/observability";
import { REDIS_KEY_PREFIXES } from "../../src/lib/redis/namespaces";
import { createEvaluations } from "../../src/modules/agent/evaluations/queue";
import { createAgentAudit } from "../../src/modules/agent/observability/audit";
import { createAgentMeter } from "../../src/modules/agent/observability/meter";
import { agentTurn as input } from "../support/agent-turn";
import { reportedTokenCounts } from "../support/agent-usage";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  TEST_SECRET,
  type TestSession,
} from "../support/harness";

const path = "/api/agents/copilot/chat";
const threads = "/api/agents/copilot/threads";
const memories = "/api/agents/memories";
let bobId: string;
const adapter = fakeText();
const scores: AgentScore[] = [];
const feedback = "/api/agents/copilot/feedback";
let h: ApiTestHarness;
let alice: TestSession;
let bob: TestSession;

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    rateLimit: { mutation: { windowMs: 60_000, max: 150 } },
    agent: {
      adapter,
      sampleRate: 0,
      publishScore: async (score) => {
        scores.push(score);
      },
    },
  });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  alice = await h.signIn("admin", "Admin123!");
  const role = await alice.json("/api/roles", "POST", {
    name: "Chat",
    code: "chat_user",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  expect(role.status).toBe(201);
  const { id } = (await role.json()) as { id: number };
  const user = await h.createUser({
    name: "Bob",
    username: "bob",
    email: "bob@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  bobId = user.id;
  bob = await h.signIn("bob", "Password123!");
  expect((await bob.request(`${path}?threadId=empty`)).status).toBe(403);
  expect((await alice.json(`/api/users/${user.id}`, "PATCH", { roleIds: [id] })).status).toBe(200);
});
afterAll(async () => h?.dispose());

it("protects chat and Agent routes without requiring injected adapters", async ({
  onTestFinished,
}) => {
  const standalone = await createApiTestHarness();
  onTestFinished(standalone.dispose);
  for (const url of [path, threads, memories]) {
    expect((await standalone.app.request(url)).status).toBe(401);
  }
  expect((await standalone.app.request(feedback, { method: "POST" })).status).toBe(401);
  expect(await (await standalone.app.request("/api/auth-config")).json()).toEqual({
    mailConfigured: false,
    captcha: { provider: "none", siteKey: null },
  });
  expect((await alice.json(path, "POST", {})).status).toBe(400);
});

it("applies agent.chatEnabled immediately while keeping history and governance accessible", async () => {
  const settings = "/api/agents/settings/agent";
  expect((await alice.json(settings, "PATCH", { "agent.chatEnabled": false })).status).toBe(200);
  try {
    expect((await alice.json(path, "POST", input("paused", "paused-run"))).status).toBe(503);
    expect((await alice.request(threads)).status).toBe(200);
    expect((await alice.request("/api/metering/quotas")).status).toBe(200);
  } finally {
    expect(
      (await alice.json(settings + "/reset", "POST", { keys: ["agent.chatEnabled"] })).status,
    ).toBe(200);
  }
  expect((await alice.json(path, "POST", {})).status).toBe(400);
});

it("redacts split secrets in delivery and history, meters the run and isolates threads and replay by User", async () => {
  adapter.setResponses([
    {
      thinking: "private reasoning",
      text: "Phone 13812348888 apiKey=sk-abcdefghijk Bearer veryprivate " + "safe ".repeat(22),
    },
  ]);
  const turn = input("private", "run1");
  turn.messages[0]!.content = "Contact 13812348888 apiKey=sk-abcdefghijk";
  const response = await alice.json(path, "POST", turn);
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(stream).toContain("RUN_FINISHED");
  let text = "";
  createParser({
    onEvent: ({ data }) => {
      const chunk = JSON.parse(data) as { delta?: string };
      text += chunk.delta ?? "";
    },
  }).feed(stream);
  expect(text).toContain("Phone 138****8888 apiKey=[REDACTED] Bearer [REDACTED]");
  expect(stream + text).not.toMatch(/13812348888|abcdefghijk|veryprivate/);
  const restored = await alice.request(`${path}?threadId=private`);
  const history = await restored.text();
  expect(history).toContain("138****8888");
  expect(history).not.toMatch(/13812348888|abcdefghijk|veryprivate/);
  expect(history + stream).not.toContain("private reasoning");
  await expect
    .poll(async () => (await alice.request(memories)).json())
    .toEqual([expect.objectContaining({ text: "Contact 138****8888 apiKey=[REDACTED]" })]);
  for (const query of ["threadId=private", "runId=run1&offset=-1"])
    expect((await bob.request(`${path}?${query}`)).status).toBe(403);
  expect((await bob.json(path, "POST", input("private", "other"))).status).toBe(403);
  expect(await (await bob.request(threads)).json()).toEqual([]);
  expect((await bob.json(`${threads}/private`, "DELETE")).status).toBe(404);
  expect(await (await alice.request(threads)).json()).toContainEqual(
    expect.objectContaining({
      id: "private",
      title: "Contact 138****8888 apiKey=[REDACTED]",
    }),
  );
  expect((await alice.json(`${threads}/private`, "PATCH", { title: "My thread" })).status).toBe(
    200,
  );
  expect(await (await alice.request(threads)).json()).toContainEqual(
    expect.objectContaining({ id: "private", title: "My thread" }),
  );
  await expect
    .poll(async () =>
      (await h.db.select().from(schema.usageEvents)).map((event) => event.metricCode).sort(),
    )
    .toEqual(["ai.requests", "ai.tokens"]);
  adapter.setResponses([{ text: "Follow-up" }]);
  expect(await (await alice.json(path, "POST", input("private", "run2"))).text()).toContain(
    "RUN_FINISHED",
  );
  expect(await (await alice.request(threads)).json()).toContainEqual(
    expect.objectContaining({ id: "private", title: "My thread" }),
  );
  expect((await alice.json(`${threads}/private`, "DELETE")).status).toBe(200);
  expect((await alice.request(`${path}?runId=run1&offset=-1`)).status).toBe(403);
});

it("accepts feedback only on an owned assistant message and bridges it with the run's guard score", async () => {
  adapter.setResponses([{ text: "Call 13812348888" }]);
  const threadId = "rating";
  const runId = "rating-run";
  const stream = await (await alice.json(path, "POST", input(threadId, runId))).text();
  let messageId: string | undefined;
  createParser({
    onEvent: ({ data }) => {
      const chunk = JSON.parse(data) as { type: string; messageId?: string };
      if (chunk.type === "TEXT_MESSAGE_START") messageId = chunk.messageId;
    },
  }).feed(stream);
  expect(messageId).toBeTruthy();
  const body = { threadId, messageId, rating: "down", tags: ["incorrect"], comment: "Wrong date" };
  expect((await h.app.request(feedback, { method: "POST" })).status).toBe(401);
  expect((await bob.json(feedback, "POST", body)).status).toBe(404);
  expect((await alice.json(feedback, "POST", { ...body, messageId: `user-${runId}` })).status).toBe(
    404,
  );
  expect((await alice.json(feedback, "POST", { ...body, runId: "unknown" })).status).toBe(404);
  expect((await alice.json(feedback, "POST", { threadId, rating: "up" })).status).toBe(400);
  expect((await alice.json(feedback, "POST", body)).status).toBe(202);
  await expect
    .poll(() => scores.filter((score) => score.runId === runId))
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "feedback",
          value: 0,
          tags: ["incorrect"],
          comment: "Wrong date",
        }),
        expect.objectContaining({ name: "runtime_guard_pass", value: 0, tags: ["redaction"] }),
      ]),
    );
});

it("delivers both scores from an in-flight judge before the last evaluation worker exits", async () => {
  const app = await createApiTestHarness({ seed: true });
  const queues = createQueueRegistry();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const model = fakeText();
  model.setResponses([
    async () => {
      started.resolve();
      await finish.promise;
      return { text: '{"relevance":true,"tool_selection":false}' };
    },
  ]);
  const scores: AgentScore[] = [];
  const evaluations = createEvaluations(app.db, app.redis, queues, app.metering, {
    loadEvaluationModel: async () => model,
    publishScore: async (score) => {
      scores.push(score);
    },
  });
  try {
    await evaluations.startWorker()!.waitUntilReady();
    const run = { agentId: "copilot", threadId: "drain", runId: "last-judge" };
    await evaluations.enqueue({
      kind: "judge",
      run,
      owner: { userId: app.seeded!.superAdminUserId, deptId: app.seeded!.rootDepartment.id },
      input: { prompt: "Hello", answer: "Hi", tools: [] },
    });
    await started.promise;
    const closed = evaluations.close();
    finish.resolve();
    await closed;
    expect(scores).toHaveLength(2);
    expect(scores).toContainEqual({ ...run, name: "relevance", value: 1 });
    expect(scores).toContainEqual({ ...run, name: "tool_selection", value: 0 });
  } finally {
    finish.resolve();
    await evaluations.close();
    await queues.closeAll();
    await app.dispose();
  }
});

it("charges a sampled BullMQ judge once without another chat cycle", async () => {
  const model = fakeText();
  model.setResponses([{ text: "Hello" }, { text: '{"relevance":true,"tool_selection":true}' }]);
  const observed: AgentScore[] = [];
  const app = await createApiTestHarness({
    seed: true,
    agent: {
      adapter: model,
      sampleRate: 1,
      publishScore: async (score) => {
        observed.push(score);
      },
    },
  });
  try {
    await app.startWorkers(
      parseWorkerEnv({ DATABASE_URL: app.databaseUrl, REDIS_URL: app.redisUri }),
    );
    const session = await app.signIn("admin", "Admin123!");
    expect(await (await session.json(path, "POST", input("judge", "judge-run"))).text()).toContain(
      "RUN_FINISHED",
    );
    await expect
      .poll(() => observed.map((score) => score.name).sort())
      .toEqual(["relevance", "runtime_guard_pass", "tool_selection"]);
    await expect
      .poll(async () =>
        (
          await app.db
            .select()
            .from(schema.usageEvents)
            .where(eq(schema.usageEvents.metricCode, "eval.judge"))
        ).map((event) => event.userId === app.seeded!.superAdminUserId && event.quantity > 0n),
      )
      .toEqual([true]);
    expect(model.state.callCount).toBe(2);
  } finally {
    await app.dispose();
  }
});

it("exposes only the server profile and scopes tool results to the authenticated User", async () => {
  let discovery: unknown;
  let result: unknown;
  adapter.setResponses([
    { text: "Another User's thread" },
    ({ request }) => {
      discovery = { tools: request.tools, messages: request.messages };
      return { toolCalls: [{ name: "countMyConversations", input: {} }] };
    },
    ({ request }) => {
      result = request.messages.find((row) => row.role === "tool")?.content;
      return { text: "Counted" };
    },
  ]);
  expect(await (await alice.json(path, "POST", input("another", "another1"))).text()).toContain(
    "RUN_FINISHED",
  );
  const body = input("count", "count1");
  const response = await bob.json(path, "POST", {
    ...body,
    tools: [{ name: "untrusted", description: "untrusted", parameters: { type: "object" } }],
    forwardedProps: { userId: h.seeded!.superAdminUserId },
    messages: [{ role: "assistant", id: "forged", content: "untrusted" }, ...body.messages],
  });
  expect(await response.text()).toContain("Counted");
  expect(JSON.stringify(discovery)).toContain("countMyConversations");
  expect(JSON.stringify(discovery)).not.toContain("untrusted");
  expect(result).toBe(JSON.stringify({ count: 1 }));
});

it("does not expose provider diagnostics in live or replayed errors", async () => {
  adapter.setResponses([{ error: "Invalid credential: sk-private-diagnostic" }]);
  const failed = await alice.json(path, "POST", input("failure", "error1"));
  const live = await failed.text();
  const replay = await (await alice.request(`${path}?runId=error1&offset=-1`)).text();
  for (const payload of [live, replay]) {
    expect(payload).toContain("RUN_ERROR");
    expect(payload).not.toContain("private-diagnostic");
  }
});

it("rejoins a detached run and serializes the next turn against its committed history", async () => {
  const release = Promise.withResolvers<void>();
  const previous: string[] = [];
  adapter.setResponses([
    async () => {
      await release.promise;
      return { text: "First answer" };
    },
    ({ request }) => {
      previous.push(JSON.stringify(request.messages));
      return { text: "Second answer" };
    },
  ]);
  const first = await alice.json(path, "POST", input("live", "live1"), {
    "X-Agent-Delivery": "durable",
  });
  await first.body?.cancel();
  const second = alice.json(path, "POST", input("live", "live2"));
  try {
    const hydration = await alice.request(`${path}?threadId=live`);
    expect(await hydration.json()).toMatchObject({ activeRun: { runId: "live1" } });
    const joined = await alice.request(`${path}?runId=live1&offset=-1`);
    release.resolve();
    expect(await joined.text()).toContain("First answer");
    expect(await (await second).text()).toContain("Second answer");
    expect(previous[0]).toContain("First answer");
  } finally {
    release.resolve();
  }
});

it("drains a backpressured replay without waiting for the browser to request another frame", async () => {
  const model = fakeText();
  model.setResponses([{ text: "complete" }]);
  const replica = await createApiTestHarness({
    seed: true,
    agent: { adapter: model, sampleRate: 0 },
  });
  try {
    const session = await replica.signIn("admin", "Admin123!");
    const post = await session.json(path, "POST", input("slow-reader", "replay"));
    expect(await post.text()).toContain("RUN_FINISHED");
    const replay = await session.request(`${path}?runId=replay&offset=-1`);
    expect(replay.status).toBe(200);
    const reader = replay.body!.getReader();
    try {
      expect((await reader.read()).done).toBe(false);
      let drained = false;
      const closed = replica.drainConnections().then(() => {
        drained = true;
      });
      await expect.poll(() => drained, { timeout: 3000 }).toBe(true);
      await closed;
      expect((await session.request(`${path}?runId=replay&offset=-1`)).status).toBe(503);
      expect((await session.json(path, "POST", input("slow-reader", "late"))).status).toBe(503);
      // Consume any already buffered frames; the server, not test cleanup, must produce EOF.
      while (!(await reader.read()).done) {
        /* drain */
      }
    } finally {
      await reader.cancel();
    }
  } finally {
    await replica.dispose();
  }
});

it("stops the provider on explicit cancellation but never on another User's request", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  adapter.setResponses([
    async ({ request }) => {
      const signal = request.request!.signal!;
      started.resolve(signal);
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { text: "never delivered" };
    },
  ]);
  const body = input("cancel", "cancel1");
  const response = await alice.json(path, "POST", body, { "X-Agent-Delivery": "durable" });
  const signal = await started.promise;
  const cancel = path + "?cancel=1";
  expect((await bob.json(cancel, "POST", body)).status).toBe(403);
  expect(signal.aborted).toBe(false);
  expect((await alice.json(cancel, "POST", body)).status).toBe(204);
  expect(signal.aborted).toBe(true);
  expect(await response.text()).not.toContain("never delivered");
});

it("retains a cancelled Agent Run and isolates cross-replica cancellation and replay when a User reuses the thread ID", async ({
  onTestFinished,
}) => {
  const model = fakeText();
  const producer = await createApiTestHarness({
    seed: true,
    agent: { adapter: model, sampleRate: 0 },
  });
  onTestFinished(() => producer.dispose());
  const session = await producer.signIn("admin", "Admin123!");
  const replica = createAppWithRuntime({
    db: producer.db,
    pool: producer.pool,
    redis: producer.redis,
    fieldCryptoKeyRing: producer.fieldCryptoKeyRing,
    authSecret: TEST_SECRET,
    appUrl: TEST_BASE_URL,
    agent: {
      adapters: { adapter: fakeText(), memoryModels: fakeMemoryModels, evaluationSampleRate: 0 },
    },
  });
  onTestFinished(() => replica.close());
  const remote = createTestSession(replica.app);
  const started = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  onTestFinished(() => release.resolve());
  model.setResponses([
    async ({ request }) => {
      const signal = request.request!.signal!;
      started.resolve(signal);
      signal.addEventListener("abort", () => release.resolve(), { once: true });
      await release.promise;
      return { text: "discarded" };
    },
    async () => {
      // Keep the new run live across two cancellation polls while the old marker is still valid.
      await wait(550);
      return { text: "Fresh answer" };
    },
  ]);
  const turn = input("reused-thread", "cancelled-run");
  const send = (body: typeof turn) =>
    session.json(path, "POST", body, { "X-Agent-Delivery": "durable" });
  const replay = (runId: string) =>
    remote.request(`${path}?runId=${runId}&offset=-1`, { headers: session.headers });
  const cancelOriginal = () =>
    remote.json(`${path}?cancel=1`, "POST", turn, { cookie: session.cookie });
  const originalRun = () =>
    producer.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.runId, turn.runId));
  const first = await send(turn);
  expect(first.status).toBe(200);
  const signal = await started.promise;
  expect(signal.aborted).toBe(false);
  expect((await cancelOriginal()).status).toBe(204);
  await expect.poll(() => signal.aborted, { timeout: 3000 }).toBe(true);
  expect(await first.text()).not.toContain("discarded");
  expect(await (await replay(turn.runId)).text()).toContain('"aborted"');
  expect((await session.json(`${threads}/${turn.threadId}`, "DELETE")).status).toBe(200);

  // ADR-0040 detaches the original Agent Run but its primary key remains reserved.
  const retained = await originalRun();
  expect(retained).toMatchObject([
    { threadId: null, originThreadId: turn.threadId, status: "aborted" },
  ]);
  const collision = await send(turn);
  expect(collision.status).toBe(409);
  expect(await collision.json()).toMatchObject({ code: "CONFLICT", reasonCode: "THREAD_BUSY" });

  const next = input(turn.threadId, "fresh-run");
  const response = await send(next);
  expect(response.status).toBe(200);
  expect((await cancelOriginal()).status).toBe(403);
  const fresh = await response.text();
  expect(fresh).toContain("Fresh answer");
  expect(fresh).not.toContain('"aborted"');
  expect(await (await replay(next.runId)).text()).toBe(fresh);
  expect((await replay(turn.runId)).status).toBe(403);
  expect(await originalRun()).toEqual(retained);
});

async function pending(session: TestSession, thread: string) {
  const history = (await (await session.request(`${path}?threadId=${thread}`)).json()) as {
    interrupts: { pending: { id: string }[] };
  };
  return history.interrupts.pending.map(({ id }) => id);
}
function resume(threadId: string, answers: [string, unknown][]) {
  return {
    ...input(threadId, crypto.randomUUID()),
    messages: [],
    resume: answers.map(([interruptId, payload]) => ({ interruptId, status: "resolved", payload })),
  };
}

it("streams a keyed resume before the provider finishes and rejects the identical replay", async ({
  onTestFinished,
}) => {
  const model = fakeText();
  const app = await createApiTestHarness({ seed: true, agent: { adapter: model, sampleRate: 0 } });
  onTestFinished(() => app.dispose());
  const session = await app.signIn("admin", "Admin123!");
  const thread = "stream-resume";
  const finish = Promise.withResolvers<void>();
  model.setResponses([
    { toolCalls: [{ name: "requestUserStatus", input: { name: "admin" } }] },
    async () => {
      await finish.promise;
      return { text: "Resumed" };
    },
  ]);
  await (await session.json(path, "POST", input(thread, "stream-form"))).text();
  const [form] = await pending(session, thread);
  const body = resume(thread, [[form!, { id: app.seeded!.superAdminUserId, banned: false }]]);
  const key = crypto.randomUUID();
  const submit = () => session.json(path, "POST", body, { "Idempotency-Key": key });
  const snapshots = () => app.redis.keys(`${REDIS_KEY_PREFIXES.idempotency}*`);
  let frames = "";
  const stream = submit().then(async (response) => {
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) frames += chunk;
  });
  try {
    await expect.poll(() => frames, { timeout: 3000 }).toContain("run.accepted");
    expect(frames).not.toContain("RUN_FINISHED");
    expect(await snapshots()).toEqual([]);
  } finally {
    finish.resolve();
    await stream;
  }
  expect(frames).toContain("Resumed");
  expect(frames).toContain("RUN_FINISHED");
  expect(await snapshots()).toEqual([]);
  const claims = await app.db
    .select()
    .from(schema.agentInterrupts)
    .where(eq(schema.agentInterrupts.idempotencyKey, key));
  expect(claims).toMatchObject([{ interruptId: form, status: "resolved" }]);
  const evidence = await (await session.request("/api/agent/runs/stream-form")).json();
  expect(evidence).toMatchObject({ status: "completed", toolCalls: [{ interruptId: form }] });
  const replay = await submit();
  expect(replay.status).toBe(409);
  expect(replay.headers.has("Idempotency-In-Flight")).toBe(false);
  expect(replay.headers.has("Idempotency-Replayed")).toBe(false);
});

it("clarifies the User, checks edits and ownership before approval, commits once and exposes the redacted Audit Log", async () => {
  const target = await h.createUser({
    name: "Zhang",
    username: "zhang",
    email: "zhang@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const thread = "clarify";
  const proposed = { id: target.id, username: "zhang", banned: true, banReason: "Review" };
  const read = async () =>
    (await h.db.select().from(schema.sysUsers).where(eq(schema.sysUsers.id, target.id)))[0]!;
  const preference = "Handle Zhang's abnormal status using the Zebra checklist";
  const note = input("checklist", "remember-checklist");
  note.messages[0]!.content = preference;
  adapter.setResponses([{ text: "Noted" }]);
  await (await alice.json(path, "POST", note)).text();
  await expect
    .poll(async () => (await alice.request(memories)).json())
    .toContainEqual(expect.objectContaining({ text: preference }));
  let received: unknown;
  let resumedPrompts = "";
  adapter.setResponses([
    { toolCalls: [{ name: "requestUserStatus", input: { name: "Zhang" } }] },
    ({ request }) => {
      received = request.messages;
      resumedPrompts = JSON.stringify(request.systemPrompts);
      return { toolCalls: [{ name: "updateUserStatus", input: proposed }] };
    },
  ]);
  const first = input(thread, "question");
  first.messages[0]!.content = "Handle Zhang's abnormal status";
  expect(await (await alice.json(path, "POST", first)).text()).toContain("userStatusScope");
  const [form] = await pending(alice, thread);
  const choice = resume(thread, [[form!, { id: target.id, banned: true }]]);
  const second = await alice.json(path, "POST", choice, { "Idempotency-Key": "scope" });
  expect(await second.text()).toContain("tool-approval");
  expect(JSON.stringify(received)).toContain("userStatusScope");
  expect(resumedPrompts).toContain(preference);
  const [approval] = await pending(alice, thread);
  expect((await read()).banned).toBe(false);
  const answer = (editedArgs: unknown) =>
    resume(thread, [[approval!, { approved: true, payload: {}, editedArgs }]]);
  const headers = { "Idempotency-Key": "approve-once" };
  const edited = { ...proposed, banReason: "Investigate 13812348888" };
  expect((await alice.json(path, "POST", answer(edited))).status).toBe(400);
  expect(
    (
      await alice.json(path, "POST", answer({ ...edited, banned: "yes" }), {
        "Idempotency-Key": "invalid",
      })
    ).status,
  ).toBe(400);
  expect((await bob.json(path, "POST", answer(edited), headers)).status).toBe(403);
  expect(
    (
      await alice.json(path, "POST", answer({ ...edited, id: "other" }), {
        "Idempotency-Key": "retarget",
      })
    ).status,
  ).toBe(403);
  expect((await read()).banned).toBe(false);
  // A different, still-pending interrupt must not claim the form's key, even with a fresh run ID.
  const duplicate = answer(edited);
  expect((await alice.json(path, "POST", duplicate, { "Idempotency-Key": "scope" })).status).toBe(
    409,
  );
  expect(
    await h.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.runId, duplicate.runId)),
  ).toEqual([]);
  expect(await pending(alice, thread)).toEqual([approval]);
  const calls = adapter.state.callCount;
  const accepted = await alice.json(path, "POST", answer(edited), headers);
  const stream = await accepted.text();
  expect(stream).toContain("RUN_FINISHED");
  const events: unknown[] = [];
  createParser({ onEvent: ({ data }) => events.push(JSON.parse(data)) }).feed(stream);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "TOOL_CALL_RESULT",
      metadata: expect.objectContaining({ interruptId: approval }),
    }),
  );
  const changed = await read();
  expect(changed).toMatchObject({ banned: true, banReason: edited.banReason });
  expect(adapter.state.callCount).toBe(calls);
  expect((await alice.json(path, "POST", answer(edited), headers)).status).toBe(409);
  expect(
    (await alice.json(path, "POST", answer(edited), { "Idempotency-Key": "another" })).status,
  ).toBe(409);
  expect((await read()).updatedAt).toEqual(changed.updatedAt);
  const [record] = await h.db
    .select()
    .from(schema.agentInterrupts)
    .where(eq(schema.agentInterrupts.interruptId, approval!));
  await expect
    .poll(() => scores.filter((score) => score.subjectId === approval))
    .toMatchObject([{ name: "approval_outcome", value: 0.5 }]);
  expect(record).toMatchObject({
    status: "resolved",
    originalArgs: proposed,
    editedArgs: edited,
    decision: "approved",
    approverId: h.seeded!.superAdminUserId,
    idempotencyKey: "approve-once",
  });
  const logs = () =>
    h.db.select().from(schema.sysAuditLogs).where(eq(schema.sysAuditLogs.interruptId, approval!));
  await expect.poll(logs).toHaveLength(1);
  expect((await logs())[0]).toMatchObject({
    actorType: "agent",
    userId: h.seeded!.superAdminUserId,
    sessionId: expect.any(String),
    action: "system:user:status",
    payload: {
      before: { banned: false },
      after: { banned: true, banReason: "Investigate 138****8888" },
    },
  });
  const query = `/api/logs/audit?interruptId=${encodeURIComponent(approval!)}`;
  expect(await (await alice.request(query + "&actorType=agent")).json()).toMatchObject({
    total: 1,
    items: [{ interruptId: approval, actorType: "agent" }],
  });
  expect(await (await alice.request(query + "&actorType=user")).json()).toMatchObject({ total: 0 });
});

it.each([
  [
    QUEUE_NAMES.AGENT_AUDIT,
    "agent:audit",
    { action: "system:user:status", durationMs: 1, statusCode: 200 },
  ],
  [
    QUEUE_NAMES.METERING_INGEST,
    "metering",
    {
      metricCode: "ai.requests",
      quantity: "1",
      costMicroUsd: "0",
      estimatedCostMicroUsd: "0",
      occurredAt: new Date().toISOString(),
      idempotencyKey: "invalid-owner",
    },
  ],
] as const)(
  "logs the job ID and persistence error for failed %s jobs",
  async (queueName, scope, data) => {
    const queue = createBullMQQueue(h.redis, queueName);
    const errors = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const job = await queue.add("invalid", { ...data, userId: "missing-user" }, { attempts: 1 });
      await expect
        .poll(() => errors.mock.calls)
        .toContainEqual([
          expect.objectContaining({ scope, jobId: job.id, err: expect.any(Error) }),
          expect.any(String),
        ]);
    } finally {
      errors.mockRestore();
      await queue.close();
    }
  },
);

it("deduplicates direct Audit Log writes after repeated queue failures", async () => {
  const registry = createQueueRegistry();
  registry.onRegister((queue) => {
    vi.spyOn(queue, "add").mockRejectedValue(new Error("Queue unavailable"));
  });
  const audit = createAgentAudit(h.db, h.redis, registry);
  const event = {
    userId: bobId,
    action: "system:user:status",
    interruptId: crypto.randomUUID(),
    statusCode: 200,
    durationMs: 12,
    payload: { after: { banned: true } },
  };
  try {
    const delivery = { ...event, agentId: "ops" };
    await audit.record(delivery);
    await audit.record(delivery);
    const logs = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.interruptId, event.interruptId));
    expect(logs).toMatchObject([
      { ...event, actorType: "agent", method: "POST", path: "/api/agents/ops/chat" },
    ]);
  } finally {
    await audit.close();
    await registry.closeAll();
  }
});

it("checks the approver's current Permission and Data Scope, blocks Impersonation and never executes a rejection", async () => {
  const permissions = [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_USER_UPDATE];
  const role = await alice.json("/api/roles", "POST", {
    name: "Review",
    code: "status_review",
    dataScope: DATA_SCOPES.ALL,
    permissionCodes: permissions,
  });
  expect(role.status).toBe(201);
  const { id } = (await role.json()) as { id: number };
  const create = (username: string) =>
    h.createUser({
      name: username,
      username,
      email: `${username}@example.com`,
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
    });
  const reviewer = await create("reviewer");
  const target = await create("target");
  expect((await alice.json(`/api/users/${reviewer.id}`, "PATCH", { roleIds: [id] })).status).toBe(
    200,
  );
  const session = await h.signIn("reviewer", "Password123!");
  const thread = "authority";
  adapter.setResponses([
    {
      toolCalls: [
        { name: "updateUserStatus", input: { id: target.id, username: "target", banned: true } },
      ],
    },
    { text: "Declined" },
  ]);
  expect(await (await session.json(path, "POST", input(thread, "propose"))).text()).toContain(
    "tool-approval",
  );
  const [approval] = await pending(session, thread);
  const submit = (as: TestSession, approved = true) =>
    as.json(path, "POST", resume(thread, [[approval!, { approved, payload: {} }]]), {
      "Idempotency-Key": crypto.randomUUID(),
    });
  const operator = await h.signIn("admin", "Admin123!");
  const started = operator.applyResponse(
    await operator.json(`/api/users/${reviewer.id}/impersonate`, "POST"),
  );
  expect(started.status).toBe(200);
  expect((await submit(operator)).status).toBe(403);
  const patch = async (value: unknown) =>
    expect((await alice.json(`/api/roles/${id}`, "PATCH", value)).status).toBe(200);
  await patch({ permissionCodes: [PERMISSIONS.AGENT_CHAT] });
  expect((await submit(session)).status).toBe(403);
  await patch({ permissionCodes: permissions, dataScope: DATA_SCOPES.SELF });
  expect((await submit(session)).status).toBe(403);
  await patch({ dataScope: DATA_SCOPES.ALL });
  expect(await (await submit(session, false)).text()).toContain("RUN_FINISHED");
  expect(
    (await h.db.select().from(schema.sysUsers).where(eq(schema.sysUsers.id, target.id)))[0]?.banned,
  ).toBe(false);
  expect(
    (
      await h.db
        .select()
        .from(schema.agentInterrupts)
        .where(eq(schema.agentInterrupts.interruptId, approval!))
    )[0]?.decision,
  ).toBe("rejected");
  await expect
    .poll(() => scores.filter((score) => score.subjectId === approval))
    .toMatchObject([{ name: "approval_outcome", value: 0 }]);
});

it("validates every form in a parallel batch before consuming any answers", async () => {
  const thread = "batch";
  let received: unknown;
  adapter.setResponses([
    { toolCalls: ["Bob", "Bob"].map((name) => ({ name: "requestUserStatus", input: { name } })) },
    ({ request }) => {
      received = request.messages;
      return { text: "Done" };
    },
  ]);
  expect(await (await alice.json(path, "POST", input(thread, "multi"))).text()).toContain(
    "userStatusScope",
  );
  const ids = await pending(alice, thread);
  expect(ids).toHaveLength(2);
  const [target] = await h.db
    .select()
    .from(schema.sysUsers)
    .where(eq(schema.sysUsers.username, "bob"));
  const answer = { id: target!.id, banned: true };
  const submit = (answers: [string, unknown][]) =>
    alice.json(path, "POST", resume(thread, answers), { "Idempotency-Key": crypto.randomUUID() });
  expect((await submit([[ids[0]!, answer]])).status).toBe(400);
  expect(
    (
      await submit([
        [ids[0]!, answer],
        [ids[1]!, { id: "unlisted", banned: true }],
      ])
    ).status,
  ).toBe(400);
  expect(await pending(alice, thread)).toEqual(ids);
  expect(await (await submit(ids.map((id) => [id, answer]))).text()).toContain("RUN_FINISHED");
  expect(JSON.stringify(received).match(/userStatusScope/g)).toHaveLength(2);
});

it("defers a browser receipt until the User answers the form in the same batch", async () => {
  const thread = "deferred";
  let received = "";
  adapter.setResponses([
    {
      toolCalls: [
        { name: "requestUserStatus", input: { name: "Bob" } },
        { name: "openUsers", id: "later", input: { deptId: 42, status: "disabled" } },
      ],
    },
    ({ request }) => {
      received = JSON.stringify(request.messages);
      return { text: "Opened after selection" };
    },
  ]);
  await (await alice.json(path, "POST", input(thread, "deferred-start"))).text();
  const ids = await pending(alice, thread);
  expect(ids).toHaveLength(2);
  const form = ids.find((id) => id !== "client_tool_later")!;
  const choice = resume(thread, [[form, { id: bobId, banned: true }]]);
  expect((await alice.json(path, "POST", choice)).status).toBe(400);
  const selected = await alice.json(path, "POST", choice, { "Idempotency-Key": "deferred-form" });
  expect(await selected.text()).toContain("client_tool_later");
  expect(await pending(alice, thread)).toEqual(["client_tool_later"]);
  const receipt = resume(thread, [["client_tool_later", { opened: true }]]);
  expect(await (await alice.json(path, "POST", receipt)).text()).toContain(
    "Opened after selection",
  );
  expect(received).toContain("userStatusScope");
  expect(received).toContain("opened");
});

it("validates client receipts and requires a request key for the entire mixed approval batch", async () => {
  const thread = "mixed";
  adapter.setResponses([
    {
      toolCalls: [
        { name: "openUsers", id: "browse", input: { deptId: 42, status: "disabled" } },
        {
          name: "updateUserStatus",
          id: "review",
          input: { id: bobId, username: "bob", banned: true },
        },
      ],
    },
    { text: "Reviewed" },
  ]);
  await (await alice.json(path, "POST", input(thread, "mixed-start"))).text();
  const ids = await pending(alice, thread);
  expect(ids).toHaveLength(2);
  const approval = ids.find((id) => id !== "client_tool_browse")!;
  const answer = (opened: unknown) =>
    resume(thread, [
      [approval, { approved: false, payload: {} }],
      ["client_tool_browse", { opened }],
    ]);
  const submit = (opened: unknown) =>
    alice.json(path, "POST", answer(opened), { "Idempotency-Key": crypto.randomUUID() });
  expect((await alice.json(path, "POST", answer(true))).status).toBe(400);
  expect((await submit("yes")).status).toBe(400);
  expect(await pending(alice, thread)).toEqual(ids);
  expect(await (await submit(true)).text()).toContain("Reviewed");
});

it("recalls a Department in a new conversation, isolates memories and accepts only the guarded client receipt", async () => {
  const preference = "我常看的部门是 42";
  const filters = { deptId: 42, status: "disabled" };
  const list = async (session: TestSession) =>
    (await (await session.request(memories)).json()) as { id: string; text: string }[];
  let recalled = "",
    resumedPrompts = "",
    other = "",
    receipt = "";
  adapter.setResponses([
    { text: "Noted" },
    ({ request }) => {
      other = JSON.stringify(request.systemPrompts);
      return { toolCalls: [{ name: "openUsers", input: filters }] };
    },
    { text: "Not permitted" },
    ({ request }) => {
      recalled = JSON.stringify(request.systemPrompts);
      return { toolCalls: [{ name: "openUsers", id: "visit", input: filters }] };
    },
    ({ request }) => {
      resumedPrompts = JSON.stringify(request.systemPrompts);
      receipt = JSON.stringify(request.messages);
      return { text: "Opened" };
    },
  ]);
  const first = input("usual", "remember");
  first.messages[0]!.content = preference;
  expect(await (await alice.json(path, "POST", first)).text()).not.toContain("memory:state");
  await expect.poll(async () => (await list(alice)).map((item) => item.text)).toContain(preference);
  const memory = (await list(alice)).find((item) => item.text === preference)!;
  const target = `${memories}?id=${memory.id}`;
  expect(await list(bob)).not.toContainEqual(memory);
  expect((await bob.json(target, "DELETE")).status).toBe(404);
  const denied = await bob.json(path, "POST", {
    ...input("denied", "no-access"),
    forwardedProps: { userId: h.seeded!.superAdminUserId, threadId: "usual" },
  });
  expect(await denied.text()).not.toContain("openUsers");
  expect(other).not.toContain(preference);
  const user = input("visit-users", "navigate");
  user.messages[0]!.content = "带我去看我常看的那个部门的异常用户";
  const live = await (await alice.json(path, "POST", user)).text();
  expect(recalled).toContain(preference);
  expect(live).toContain("client_tool_visit");
  const continuation = {
    ...input("visit-users", "receipt"),
    messages: [],
    resume: [{ interruptId: "client_tool_visit", status: "resolved", payload: { opened: true } }],
  };
  expect((await bob.json(path, "POST", continuation)).status).toBe(403);
  const beforeResume = await list(alice);
  const resumed = await alice.json(path, "POST", continuation);
  expect(await resumed.text()).toContain("Opened");
  expect(receipt).toContain("opened");
  expect(resumedPrompts).toContain(preference);
  expect(await list(alice)).toEqual(beforeResume);
  expect((await alice.json(path, "POST", { ...continuation, runId: "replay" })).status).toBe(403);
  const operator = await h.signIn("admin", "Admin123!");
  const impersonation = await operator.json(`/api/users/${bobId}/impersonate`, "POST");
  expect(impersonation.status).toBe(200);
  operator.applyResponse(impersonation);
  expect((await operator.request(memories)).status).toBe(403);
  expect((await operator.json(path, "POST", input("blocked", "blocked"))).status).toBe(403);
  expect((await operator.json(target, "DELETE")).status).toBe(403);
  expect((await alice.json(target, "DELETE")).status).toBe(200);
  expect(await list(alice)).not.toContainEqual(memory);
});

it("retains more than 50 extracted memories without expiry and recalls related Chinese preferences", async () => {
  const memory = createAgentMemory({
    db: h.db,
    onError: (cause) => {
      throw cause;
    },
  });
  const auth = {
    userId: h.seeded!.superAdminUserId,
    tenantId: "long-lived",
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const model = fakeText();
  const preference = "用户偏爱无糖拿铁";
  const queries: string[] = [];
  const bound = memory.withModels(() => ({
    ...fakeMemoryModels(auth),
    async embed(text) {
      queries.push(text);
      return [preference, "早餐要喝什么"].includes(text) ? [1, 0] : [0, 1];
    },
    async extract(text) {
      if (text === "早餐要喝什么") return [];
      return [
        {
          kind: "preference",
          text: text === "我常喝无糖拿铁" ? preference : "偏好" + text,
          importance: 0.9,
        },
      ];
    },
  }));
  async function send(content: string) {
    let prompts = "";
    model.setResponses([
      ({ request }) => {
        prompts = JSON.stringify(request.systemPrompts);
        return { text: "Noted" };
      },
    ]);
    const stream = chat({
      adapter: model,
      threadId: content,
      messages: [{ role: "user", content }],
      middleware: [bound.middleware(auth)],
    });
    for await (const chunk of stream) expect(chunk.type).not.toBe("RUN_ERROR");
    return prompts;
  }
  await send("我常喝无糖拿铁");
  for (let i = 0; i < 50; i++) await send(String(i));
  await expect.poll(async () => (await memory.list(auth)).length).toBe(51);
  const records = await memory.list(auth);
  const target = records.find((row) => row.text === preference)!;
  expect(
    await h.db.$count(schema.agentMemories, eq(schema.agentMemories.tenantId, auth.tenantId)),
  ).toBe(51);
  expect(await memory.list({ ...auth, tenantId: "different" })).toEqual([]);
  // A missing API Key fails the revocation check before memory isolation is evaluated.
  const issued = await alice.json("/api/me/api-keys", "POST", {
    name: "Memory isolation",
    permissions: [PERMISSIONS.AGENT_CHAT],
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  expect(issued.status).toBe(201);
  const { id: apiKeyId } = (await issued.json()) as { id: string };
  expect(await memory.list({ ...auth, apiKeyId })).toEqual([]);
  expect(await memory.delete({ ...auth, apiKeyId }, target.id)).toBe(false);
  const recall = await send("早餐要喝什么");
  expect(recall).toContain(preference);
  expect(recall).not.toContain("偏好49");
  expect(queries).not.toContain("Noted");
  expect(await memory.delete(auth, target.id)).toBe(true);
  expect(await h.db.$count(schema.agentMemories, eq(schema.agentMemories.id, target.id))).toBe(0);
  expect(await send("早餐要喝什么")).not.toContain(preference);
  expect(await memory.list(auth)).toHaveLength(50);
});

it("compacts the model view but restores the full conversation after refresh", async () => {
  const long = "old analysis ".repeat(5200);
  const first = input("analysis", "large");
  // The fake memory extractor copies every User message into the next system prompt.
  // Use a long answer so the summary still fits after reserving those instructions.
  let sent = "";
  adapter.setResponses([
    { text: long },
    {
      text: JSON.stringify({
        goals: ["Review results"],
        constraints: [],
        decisions: [],
        openQuestions: [],
      }),
    },
    ({ request }) => {
      sent = JSON.stringify(request.messages);
      return { text: "Continued" };
    },
  ]);
  await (await alice.json(path, "POST", first)).text();
  const live = await (await alice.json(path, "POST", input("analysis", "smaller"))).text();
  expect(live).toContain("Continued");
  expect(live).not.toContain("old analysis");
  expect(sent).toContain("Review results");
  expect(sent).not.toContain("old analysis");
  expect(sent).toContain("Hello");
  const history = await (await alice.request(`${path}?threadId=analysis`)).text();
  expect(history).toContain(long);
  expect(history).toContain("Continued");
});

it("records extraction and summary usage through the ingestion worker", async () => {
  const owner = {
    userId: bobId,
    deptId: h.seeded!.rootDepartment.id,
    agentId: "report",
    traceId: crypto.randomUUID(),
  };
  const options = {
    owner,
    meter: createAgentMeter(h),
    threadId: "report",
    text: "Three disabled Users",
  };
  adapter.setResponses([{ text: '{"count":3}' }]);
  expect(
    await extract({ ...options, adapter, outputSchema: z.object({ count: z.int() }) }),
  ).toEqual({ count: 3 });
  await summarize({
    ...options,
    adapter: {
      kind: "summarize",
      name: "test",
      model: "local",
      "~types": { providerOptions: {} },
      summarize: async () => ({
        id: "summary",
        model: "local",
        summary: "Three",
        usage: { promptTokens: 7, completionTokens: 1, totalTokens: 8 },
      }),
    },
  });
  await expect
    .poll(async () => {
      const events = await h.db
        .select()
        .from(schema.usageEvents)
        .where(eq(schema.usageEvents.traceId, owner.traceId));
      return events.filter((row) => row.userId === bobId && row.quantity > 0n);
    })
    .toEqual(
      expect.arrayContaining(
        ["summarize", "extract"].flatMap((activity) =>
          ["ai.requests", "ai.tokens"].map((metricCode) =>
            expect.objectContaining({ metricCode, metadata: { activity } }),
          ),
        ),
      ),
    );
});

it("settles generated tokens against TPM and rejects the next chat before generation", async () => {
  const quota = await alice.json("/api/metering/quotas", "POST", {
    scopeType: "user",
    scopeId: bobId,
    metricCode: "ai.tokens",
    period: "minute",
    limit: 10,
  });
  expect(quota.status).toBe(201);
  const { id } = (await quota.json()) as { id: number };
  try {
    adapter.setResponses([{ text: "A response with more than ten tokens. ".repeat(5) }]);
    const first = await bob.json(path, "POST", input("tpm", "tpm-first"));
    expect(first.status).toBe(200);
    const tokens = reportedTokenCounts(await first.text()).reduce((sum, count) => sum + count, 0);
    expect(tokens).toBeGreaterThan(10);
    const calls = adapter.state.callCount;
    const denied = await bob.json(path, "POST", input("tpm", "tpm-next"));
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(adapter.state.callCount).toBe(calls);

    // Changing a limit retains the window: exactly one more token must reopen it.
    const setLimit = async (limit: number) => {
      expect((await alice.json(`/api/metering/quotas/${id}`, "PATCH", { limit })).status).toBe(200);
    };
    await setLimit(tokens);
    expect((await bob.json(path, "POST", input("tpm", "tpm-full"))).status).toBe(429);
    await setLimit(tokens + 1);
    adapter.setResponses([{ text: "Reopened" }]);
    expect(await (await bob.json(path, "POST", input("tpm", "tpm-open"))).text()).toContain(
      "Reopened",
    );
  } finally {
    expect((await alice.json(`/api/metering/quotas/${id}`, "DELETE")).status).toBe(200);
  }
});

it("enforces the API Key subset and the agent request window before invoking the provider", async () => {
  const issued = await alice.json("/api/me/api-keys", "POST", {
    name: "Chat key",
    permissions: [PERMISSIONS.AGENT_CHAT],
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const { token } = (await issued.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  expect((await h.app.request(`${path}?threadId=live`, { headers })).status).toBe(403);
  const quota = await alice.json("/api/metering/quotas", "POST", {
    scopeType: "agent",
    scopeId: "copilot",
    metricCode: "ai.requests",
    period: "minute",
    limit: 1,
  });
  expect(quota.status).toBe(201);
  adapter.setResponses([{ text: "ok" }]);
  expect(await (await bob.json(path, "POST", input("quota", "one"))).text()).toContain("ok");
  const calls = adapter.state.callCount;
  const denied = await bob.json(path, "POST", input("quota", "two"));
  expect(denied.status).toBe(429);
  expect(Number(denied.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(adapter.state.callCount).toBe(calls);
  const { id } = (await quota.json()) as { id: number };
  expect((await alice.json(`/api/metering/quotas/${id}`, "DELETE")).status).toBe(200);
  const budget = await alice.json("/api/metering/quotas", "POST", {
    scopeType: "agent",
    scopeId: "copilot",
    metricCode: "ai.tokens",
    period: "month",
    limit: 1,
  });
  expect(budget.status).toBe(201);
  adapter.setResponses([{ text: "over the monthly budget" }]);
  expect(await (await bob.json(path, "POST", input("quota", "paid"))).text()).toContain(
    "RUN_FINISHED",
  );
  expect((await bob.json(path, "POST", input("quota", "over"))).status).toBe(402);
});
