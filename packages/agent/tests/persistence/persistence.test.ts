import { Readable } from "node:stream";

import { chat } from "@tanstack/ai";
import { withPersistence } from "@tanstack/ai-persistence";
import { runPersistenceConformance } from "@tanstack/ai-persistence/testkit";
import { createDb, createDbPool, migrateDatabase, schema, type DbPool } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";

import { threadLocks } from "../../src/server/execution/delivery";
import {
  markApprovalDispatched,
  recoverExpiredRuns,
  reserveRun,
} from "../../src/server/execution/runs";
import { createAgentRuntime } from "../../src/server/execution/runtime";
import { guardResume } from "../../src/server/interrupts/resume-guard";
import { createAgentMemory } from "../../src/server/memory";
import { createMemoryModels } from "../../src/server/memory/models";
import { createChatPersistence, type StoreOptions } from "../../src/server/persistence/persistence";
import {
  type AgentAuthContext,
  defineAgentTool,
  ToolRegistry,
} from "../../src/server/tools/registry";
import { fakeText, fakeMemoryModels } from "../../src/testing";

let postgres: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
let cache: Awaited<ReturnType<RedisContainer["start"]>>;
let redis: Redis;
let pool: DbPool;
const objects = new Map<string, string | Uint8Array>();
const blobStorage: StoreOptions["storage"] = {
  async putObject({ key, body }) {
    objects.set(key, body);
  },
  async readObject(key) {
    return Readable.from([Buffer.from(objects.get(key)!)]);
  },
  async deleteObject(key) {
    objects.delete(key);
  },
};
function makeStore(onError?: StoreOptions["onError"], storage?: Partial<StoreOptions["storage"]>) {
  return createChatPersistence({
    onError,
    db: createDb(pool),
    redis,
    prefix: "test:",
    owner: { userId: "alice", agentId: "assistant" },
    storage: { ...blobStorage, ...storage },
  });
}
let store: ReturnType<typeof createChatPersistence>;
let definitionVersion: NonNullable<StoreOptions["definitionVersion"]>;
beforeAll(async () => {
  [postgres, cache] = await Promise.all([
    new PostgreSqlContainer("pgvector/pgvector:pg17").start(),
    new RedisContainer("redis:7-alpine").start(),
  ]);
  redis = new Redis(cache.getConnectionUrl());
  pool = createDbPool(postgres.getConnectionUri());
  const db = createDb(pool);
  await migrateDatabase(db);
  await db
    .insert(schema.sysUsers)
    .values({ id: "alice", username: "alice", name: "Alice", email: "alice@example.com" });
  const [definition] = await db
    .insert(schema.agentDefinitions)
    .values({ slug: "assistant", name: "Assistant" })
    .returning();
  const [version] = await db
    .insert(schema.agentDefinitionVersions)
    .values({
      definitionId: definition!.id,
      versionNumber: 1,
      tools: [],
      bindingSnapshots: { models: {}, skills: {}, mcpServers: {}, knowledgeBases: {} },
    })
    .returning();
  definitionVersion = {
    definitionId: definition!.id,
    definitionVersionId: version!.id,
    definitionVersionNumber: version!.versionNumber,
  };
  // The TanStack conformance suite observes listener failures through a console.error spy.
  store = makeStore((cause) => console.error(cause));
}, 120_000);
afterAll(async () => {
  redis?.disconnect();
  await pool?.end();
  await Promise.all([postgres?.stop(), cache?.stop()]);
});

runPersistenceConformance("PostgreSQL + Redis chat", () => store.persistence, {
  checks: ["messages.metadata", "runs.listByThread.state"],
  twin: () => makeStore().persistence,
});

it("finishes a reserved Agent Run when the stream cannot start and releases the thread", async ({
  onTestFinished,
}) => {
  const threadId = "failed-stream";
  const runtime = createAgentRuntime({
    definitionVersion,
    db: createDb(pool),
    redis,
    prefix: "test:",
    storage: blobStorage,
    agentId: "assistant",
    loadRun: async () => ({
      adapter: fakeText(),
      profile: { tools: [] },
      memory: createAgentMemory({
        db: createDb(pool),
        onError: vi.fn(),
      }).withModels(fakeMemoryModels),
    }),
    onError: vi.fn(),
  });
  onTestFinished(() => runtime.close());
  const auth: AgentAuthContext = {
    userId: "alice",
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const runId = "no-stream";
  const timer = vi.spyOn(globalThis, "setInterval").mockImplementationOnce(() => {
    throw new Error("Unable to schedule cancellation");
  });
  try {
    const response = await runtime.handle(
      new Request("http://localhost/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId,
          runId,
          tools: [],
          context: [],
          messages: [{ id: "q", role: "user", content: "Hello" }],
        }),
      }),
      auth,
    );
    expect(response.status).toBe(503);
  } finally {
    timer.mockRestore();
  }
  const { runs } = store.persistence.stores;
  expect(await runs.get(runId)).toMatchObject({ status: "failed", finishedAt: expect.any(Number) });
  expect(await runs.findActiveRun(threadId)).toBeNull();
  const replay = await runtime.handle(
    new Request("http://localhost/chat?runId=no-stream&offset=-1", {
      signal: AbortSignal.timeout(1500),
    }),
    auth,
  );
  expect(await replay.text()).not.toContain("RUN_STARTED");
});

async function proposeRenames(threadId: string, ...names: string[]) {
  const { stores } = store.persistence;
  const auth: AgentAuthContext = {
    userId: "alice",
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [PERMISSIONS.SYSTEM_USER_UPDATE],
    dataScopes: [],
  };
  const write = vi.fn((name: string) => name);
  const rename = defineAgentTool({
    name: "renameUser",
    description: "Rename a User",
    permission: PERMISSIONS.SYSTEM_USER_UPDATE,
    riskLevel: "write",
    inputSchema: z.object({ name: z.string() }),
    authorizeApproval: async () => true,
  }).server(({ name }) => write(name));
  const profile = { id: "assistant", tools: [rename] };
  const registry = new ToolRegistry(profile);
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: names.map((name) => ({
        id: `${threadId}-${name}`,
        name: "renameUser",
        input: { name },
      })),
    },
  ]);
  await chat({
    threadId,
    runId: `propose-${threadId}`,
    adapter,
    context: auth,
    stream: false,
    messages: [{ role: "user", content: `Rename the User to ${names.join(" then ")}` }],
    tools: registry.tools(auth),
    middleware: [withPersistence({ stores })],
  });
  const pending = await stores.interrupts.listPending(threadId);
  expect(pending).toHaveLength(names.length);
  const resume = pending.map(({ interruptId }) => ({
    interruptId,
    status: "resolved" as const,
    payload: { approved: true, payload: {} },
  }));
  return { adapter, profile, registry, auth, pending, resume, write };
}

it("finishes the original Run only when its last approval is resolved", async () => {
  const { pending } = await proposeRenames("finish-approvals", "Bob", "Dan");
  const { runs, interrupts } = store.persistence.stores;
  const [first, second] = pending;
  const original = () => runs.get(first!.runId);
  await interrupts.resolve(first!.interruptId, { approved: true });
  expect(await original()).toMatchObject({ status: "interrupted" });
  expect((await original())?.finishedAt).toBeUndefined();
  await interrupts.resolve(second!.interruptId, { approved: false });
  const last = await interrupts.get(second!.interruptId);
  expect(last?.resolvedAt).toEqual(expect.any(Number));
  expect(await original()).toMatchObject({ status: "completed", finishedAt: last!.resolvedAt });
});

it("rejects an expired approval before cleanup even with a valid decision", async () => {
  const threadId = "approval-expiry";
  const { auth, pending, registry, resume } = await proposeRenames(threadId, "Bob");
  const expiresAt = pending[0]!.requestedAt + 86_400_000;
  expect(pending[0]).toMatchObject({ expiresAt: new Date(expiresAt) });
  const now = vi.spyOn(Date, "now").mockReturnValue(expiresAt);
  try {
    await expect(
      guardResume({
        pending,
        threadId,
        registry,
        auth,
        forms: [],
        key: threadId,
        resume,
        listByRun: store.persistence.stores.interrupts.listByRun,
      }),
    ).rejects.toMatchObject({ status: 409 });
  } finally {
    now.mockRestore();
  }
});

it("retries an interrupted resume only if the User's write has not passed the guard", async ({
  onTestFinished,
}) => {
  const threadId = "approval-retry";
  const { adapter, profile, auth, resume, write } = await proposeRenames(threadId, "Bob");
  const before = new AbortController();
  const after = new AbortController();
  write.mockImplementation((name) => {
    after.abort();
    return name;
  });
  const onError = vi.fn();
  const runtime = createAgentRuntime({
    definitionVersion,
    db: createDb(pool),
    redis,
    prefix: "test:",
    storage: blobStorage,
    agentId: profile.id,
    loadRun: async () => ({
      adapter,
      profile,
      memory: createAgentMemory({
        db: createDb(pool),
        onError,
      }).withModels(fakeMemoryModels),
    }),
    meter: {
      async admit() {
        // The first request disconnects during admission, before any tool can run.
        before.abort();
        return { status: 200 };
      },
      record() {},
    },
    onError,
  });
  onTestFinished(() => runtime.close());
  function submit(runId: string, signal?: AbortSignal) {
    return runtime.handle(
      new Request("http://localhost/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "rename-once" },
        body: JSON.stringify({ threadId, runId, tools: [], context: [], messages: [], resume }),
        signal,
      }),
      auth,
    );
  }
  expect((await submit("before-write", before.signal)).status).toBe(503);
  expect(write).not.toHaveBeenCalled();
  const retried = await submit("after-write", after.signal);
  expect(retried.status).toBe(200);
  await retried.text();
  expect(after.signal.aborted).toBe(true);
  expect((await submit("duplicate-write")).status).toBe(409);
  expect(write).toHaveBeenCalledExactlyOnceWith("Bob");
});

it.each(["failed", "aborted", "expired"] as const)(
  "retries an undispatched batch after %s but never repeats a partially dispatched batch",
  async (outcome) => {
    const db = createDb(pool);
    const threadId = "approval-batch-" + outcome;
    const { auth, pending, registry, resume, write } = await proposeRenames(threadId, "Bob", "Dan");
    const call = { toolCallId: threadId + "-Bob", toolName: "renameUser", args: { name: "Bob" } };
    const { runs } = store.persistence.stores;
    async function claim(id: string) {
      const batch = await guardResume({
        pending,
        threadId,
        registry,
        auth,
        forms: [],
        key: threadId,
        listByRun: store.persistence.stores.interrupts.listByRun,
        resume,
      });
      const run = { threadId, runId: threadId + id, startedAt: 1 };
      await db.transaction(async (tx) =>
        reserveRun(tx, { ...run, attribution: await store.ensure(threadId, undefined, tx) }, batch),
      );
      return { run, batch };
    }
    async function interrupt(runId: string) {
      if (outcome === "expired") {
        await recoverExpiredRuns({ db, redis, prefix: "test:" }, threadId);
      } else {
        await runs.update(runId, { status: outcome, finishedAt: Date.now() });
      }
      expect((await runs.get(runId))?.status).toBe(outcome === "expired" ? "failed" : outcome);
    }

    const first = await claim("-first");
    expect(first.batch.consume({ ...call, args: { name: "Carol" } })).toBeUndefined();
    // Matching the arguments alone cannot authorize a write if marking dispatch fails.
    expect(first.batch.consume(call)).toBeDefined();
    await interrupt(first.run.runId);
    await expect(markApprovalDispatched(db, first.run)).rejects.toThrow();

    const retry = await claim("-retry");
    const consume = new Proxy(retry.batch.consume, {});
    expect(consume(call)).toMatchObject({ toolName: call.toolName, args: call.args });
    expect(retry.batch.consume(call)).toBeUndefined();
    await markApprovalDispatched(db, retry.run);
    write(call.args.name);
    await interrupt(retry.run.runId);
    await expect(claim("-duplicate")).rejects.toMatchObject({ status: 409 });
    expect(write).toHaveBeenCalledExactlyOnceWith("Bob");
  },
);

it("stores large tool results privately and removes them when the thread is deleted", async () => {
  const before = objects.size;
  const messages = [
    {
      role: "tool" as const,
      content: "x".repeat(80000),
      toolCallId: "call",
      metadata: { app: { count: 7 } },
    },
  ];
  await store.persistence.stores.messages.saveThread("large", messages);
  expect(objects.size).toBe(before + 1);
  const rows = await pool.query("SELECT value FROM agent_messages WHERE thread_id = 'large'");
  expect(JSON.stringify(rows.rows)).not.toContain("x".repeat(100));
  expect(await store.persistence.stores.messages.loadThread("large")).toEqual(messages);
  await store.deleteThread("large");
  expect(objects.size).toBe(before);
});

it("reports subscription errors and continues delivering notifications", async () => {
  const onError = vi.fn();
  const { log } = makeStore(onError).persistence.stores;
  const error = new Error("Listener failed");
  const listener = vi.fn().mockImplementationOnce(() => {
    throw error;
  });
  const logId = "listener";
  const stop = log.subscribe({ logId, listener });
  try {
    await log.append({ logId, seq: 1, epoch: 0, records: [{ type: "one" }] });
    await expect.poll(() => onError.mock.calls).toEqual([[error]]);
    await log.append({ logId, seq: 2, epoch: 0, records: [{ type: "two" }] });
    await expect.poll(() => listener.mock.calls.length).toBe(2);
  } finally {
    stop();
  }
});

const cleanupError = new Error("Object storage unavailable");
const failingCleanup = {
  async deleteObject() {
    throw cleanupError;
  },
};

it("keeps committed thread saves and deletes when stale object cleanup fails", async () => {
  const onError = vi.fn();
  const threadStore = makeStore(onError, failingCleanup);
  const { messages } = threadStore.persistence.stores;
  const tool = { role: "tool" as const, toolCallId: "call", content: "x".repeat(80000) };
  const replacement = [{ ...tool, content: "y".repeat(80000) }];
  await messages.saveThread("cleanup", [tool]);
  await messages.saveThread("cleanup", replacement);
  expect(await messages.loadThread("cleanup")).toEqual(replacement);
  expect(onError).toHaveBeenCalledExactlyOnceWith(cleanupError);

  expect(await threadStore.deleteThread("cleanup")).toBe(true);
  expect(await messages.loadThread("cleanup")).toEqual([]);
  expect(onError).toHaveBeenNthCalledWith(2, cleanupError);
});

it("preserves a failed save's original error when rollback cleanup also fails", async () => {
  const onError = vi.fn();
  const uploadError = new Error("Second upload failed");
  const { persistence } = makeStore(onError, {
    ...failingCleanup,
    putObject: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(uploadError),
  });
  const tool = { role: "tool" as const, toolCallId: "call", content: "x".repeat(80000) };
  await expect(persistence.stores.messages.saveThread("rollback", [tool, tool])).rejects.toBe(
    uploadError,
  );
  expect(onError).toHaveBeenCalledExactlyOnceWith(cleanupError);
});

it("keeps blob replacements and deletes when stale object cleanup fails", async () => {
  const onError = vi.fn();
  const { blobs } = makeStore(onError, failingCleanup).persistence.stores;
  await blobs.put("cleanup", new Blob(["old"]));
  const replacement = await blobs.put("cleanup", new Blob(["new"]));
  expect(await blobs.head("cleanup")).toMatchObject({ etag: replacement.etag });
  expect(onError).toHaveBeenCalledExactlyOnceWith(cleanupError);
  await blobs.delete("cleanup");
  expect(await blobs.head("cleanup")).toBeNull();
  expect(onError).toHaveBeenNthCalledWith(2, cleanupError);
});

it("reports failed lock release without masking the operation error", async () => {
  const onError = vi.fn();
  const releaseError = new Error("Redis unavailable");
  const operationError = new Error("Operation failed");
  const client = redis.duplicate({ lazyConnect: true });
  vi.spyOn(client, "watch").mockRejectedValueOnce(releaseError);
  const disconnect = vi.spyOn(client, "disconnect");
  const duplicate = vi.spyOn(redis, "duplicate").mockReturnValueOnce(client);
  try {
    const locks = threadLocks(redis, "test:", new AbortController().signal, onError);
    await expect(
      locks.withLock("release", async () => {
        throw operationError;
      }),
    ).rejects.toBe(operationError);
    expect(onError).toHaveBeenCalledExactlyOnceWith(releaseError);
    expect(disconnect).toHaveBeenCalledOnce();
  } finally {
    duplicate.mockRestore();
    client.disconnect();
  }
});

it("streams a conversation turn cleanly when memory is omitted from loadRun", async ({
  onTestFinished,
}) => {
  const adapter = fakeText();
  adapter.setResponses([{ text: "Hello without memory!" }]);
  const runtime = createAgentRuntime({
    definitionVersion,
    db: createDb(pool),
    redis,
    prefix: "test:",
    storage: blobStorage,
    agentId: "assistant",
    loadRun: async () => ({
      adapter,
      profile: { tools: [] },
    }),
    onError: vi.fn(),
  });
  onTestFinished(() => runtime.close());
  const auth: AgentAuthContext = {
    userId: "alice",
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const response = await runtime.handle(
    new Request("http://localhost/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        threadId: "no-memory-thread",
        runId: "no-memory-run",
        tools: [],
        context: [],
        messages: [{ role: "user", content: "Hello without memory", id: "m1" }],
      }),
    }),
    auth,
  );
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain("RUN_FINISHED");
});

it("reuses a metered summary between Agent Runs without replacing the transcript", async ({
  onTestFinished,
}) => {
  const threadId = "long-conversation";
  const adapter = fakeText();
  const sent: string[] = [];
  const record = vi.fn();
  const answer = ({ request }: { request: { messages: unknown } }) => {
    sent.push(JSON.stringify(request.messages));
    return { text: "ok" };
  };
  adapter.setResponses([
    answer,
    {
      text: JSON.stringify({
        goals: ["plan"],
        constraints: ["keep blue"],
        decisions: [],
        openQuestions: [],
      }),
    },
    answer,
    answer,
  ]);
  const runtime = createAgentRuntime({
    definitionVersion,
    db: createDb(pool),
    redis,
    prefix: "test:",
    storage: blobStorage,
    agentId: "assistant",
    onError: vi.fn(),
    meter: { admit: async () => ({ status: 200 }), record },
    loadRun: async () => ({ adapter, profile: { tools: [] } }),
  });
  onTestFinished(() => runtime.close());
  const auth: AgentAuthContext = {
    userId: "alice",
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const initial = "initial " + "long".repeat(14000);
  for (const [i, content] of [initial, "follow up", "last question"].entries()) {
    const response = await runtime.handle(
      new Request("http://localhost/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId,
          runId: "rolling-" + i,
          tools: [],
          context: [],
          messages: [{ id: "q" + i, role: "user", content }],
        }),
      }),
      auth,
    );
    expect(await response.text()).not.toContain("RUN_ERROR");
  }
  expect(sent).toHaveLength(3);
  expect(sent[0]).toContain("initial");
  for (const body of sent.slice(1)) {
    expect(body).toContain("keep blue");
    expect(body).not.toContain("initial");
  }
  expect(
    record.mock.calls
      .filter(([e]) => e.metadata?.activity === "compaction")
      .map(([e]) => e.metricCode),
  ).toEqual(["ai.requests", "ai.tokens"]);
  expect((await store.persistence.stores.messages.loadThread(threadId))[0]?.content).toBe(initial);
  await store.deleteThread(threadId);
  expect(await store.summaries(threadId).get(threadId)).toBeNull();
});

it("releases the thread before Agent Memory extraction and cancels pending saves on close", async ({
  onTestFinished,
}) => {
  const db = createDb(pool);
  const userId = crypto.randomUUID();
  await db
    .insert(schema.sysUsers)
    .values({ id: userId, username: userId, name: userId, email: userId + "@example.com" });
  const auth: AgentAuthContext = {
    userId,
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const onError = vi.fn();
  const memory = createAgentMemory({ db, onError });
  const admissionStarted = Promise.withResolvers<void>();
  const releaseAdmission = Promise.withResolvers<void>();
  let admissions = 0;
  const record = vi.fn();
  const memoryAdapter = fakeText();
  memoryAdapter.structuredOutput = async ({ chatOptions }) => {
    const signal = chatOptions.request!.signal!;
    started.resolve();
    try {
      await new Promise<never>((_resolve, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      throw new Error("Unexpected extraction completion");
    } finally {
      stopped.resolve();
    }
  };
  const models = createMemoryModels(
    memoryAdapter,
    { model: "vector", baseURL: "https://memory.test/v1", apiKey: "test-key" },
    "assistant",
    {
      async admit() {
        if (++admissions === 2) {
          admissionStarted.resolve();
          await releaseAdmission.promise;
        }
        return { status: 200 };
      },
      record,
    },
  );
  const runtime = createAgentRuntime({
    definitionVersion,
    db,
    redis,
    prefix: "test:",
    storage: blobStorage,
    agentId: "assistant",
    onError,
    loadRun: async () => {
      const adapter = fakeText();
      adapter.setResponses([{ text: "Noted" }]);
      return {
        adapter,
        profile: { tools: [] },
        memory: memory.withModels(models),
      };
    },
  });
  onTestFinished(() => {
    releaseAdmission.resolve();
    return runtime.close();
  });
  const threadId = crypto.randomUUID();
  async function send(content: string) {
    const response = await runtime.handle(
      new Request("http://localhost/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId,
          runId: crypto.randomUUID(),
          messages: [{ id: crypto.randomUUID(), role: "user", content }],
          tools: [],
          context: [],
        }),
      }),
      auth,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("RUN_FINISHED");
  }
  await send("First preference");
  await started.promise;
  await send("Second preference");
  await admissionStarted.promise;
  const closing = runtime.close();
  releaseAdmission.resolve();
  await closing;
  await stopped.promise;
  expect(record.mock.calls.filter(([event]) => event.metricCode === "ai.requests")).toHaveLength(1);
  expect(await memory.list(auth)).toEqual([]);
  expect(onError).toHaveBeenCalledWith(
    expect.objectContaining({ phase: "reconcile", code: "aborted" }),
  );
}, 15000);

it("does not recall or save personal Agent Memory for a background Agent Run", async ({
  onTestFinished,
}) => {
  const db = createDb(pool);
  const userId = crypto.randomUUID();
  await db.insert(schema.sysUsers).values({
    id: userId,
    username: userId,
    name: userId,
    email: userId + "@example.com",
    serviceAccount: true,
  });
  const auth: AgentAuthContext = {
    userId,
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const memory = createAgentMemory({ db, onError: vi.fn() });
  const memoryAdapter = fakeText();
  const extract = vi.spyOn(memoryAdapter, "structuredOutput");
  const fetch = vi.fn<typeof globalThis.fetch>();
  const record = vi.fn();
  const models = createMemoryModels(
    memoryAdapter,
    { model: "vector", baseURL: "https://memory.test/v1", apiKey: "test-key", fetch },
    "assistant",
    { admit: async () => ({ status: 200 }), record },
  );
  const adapter = fakeText();
  adapter.setResponses([{ text: "Background reply" }]);
  await db.insert(schema.agentMemories).values({
    id: crypto.randomUUID(),
    userId,
    text: "Background reply",
    kind: "fact",
    embedding: [1, 0],
    embeddingModel: models(auth).embeddingModel,
  });
  const runtime = createAgentRuntime({
    definitionVersion,
    db,
    redis,
    prefix: "test:",
    storage: blobStorage,
    agentId: "assistant",
    onError: vi.fn(),
    loadRun: async () => ({
      adapter,
      profile: { tools: [] },
      memory: memory.withModels(models),
    }),
  });
  onTestFinished(() => runtime.close());
  const result = await runtime.runBackground(
    {
      prompt: "Daily summary",
      signal: new AbortController().signal,
      automation: {
        automationName: "Daily summary",
        triggerType: "scheduled",
        skipDelivery: true,
        timezone: "UTC",
        triggeredAt: new Date().toISOString(),
        lastSucceededAt: null,
      },
    },
    auth,
  );
  expect(result).toMatchObject({ status: "completed" });
  expect(fetch).not.toHaveBeenCalled();
  expect(record).not.toHaveBeenCalled();
  expect(extract).not.toHaveBeenCalled();
  expect(await memory.list(auth)).toEqual([{ id: expect.any(String), text: "Background reply" }]);
});
