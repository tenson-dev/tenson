import { createHash, randomUUID } from "node:crypto";

import {
  createDb,
  createDbPool,
  migrateDatabase,
  schema,
  type Database,
  type DbPool,
} from "@tenson/db";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import {
  createAgentMemory,
  createMemoryModels,
  type MemoryModels,
  type AgentAuthContext,
} from "../src/server";
import { recallMemory } from "../src/server/memory/recall";
import { reconcileMemory } from "../src/server/memory/reconcile";
import { memoryStore } from "../src/server/memory/store";
import { chat, fakeText } from "../src/testing";

let postgres: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
let db: Database;
let pool: DbPool;
let cache: Awaited<ReturnType<RedisContainer["start"]>>;
let client: Redis;
beforeAll(async () => {
  [postgres, cache] = await Promise.all([
    new PostgreSqlContainer("pgvector/pgvector:pg17").start(),
    new RedisContainer("redis:7-alpine").start(),
  ]);
  pool = createDbPool(postgres.getConnectionUri());
  db = createDb(pool);
  await migrateDatabase(db);
  client = new Redis(cache.getConnectionUrl());
}, 120_000);
afterAll(async () => {
  client?.disconnect();
  await pool?.end();
  await Promise.all([postgres?.stop(), cache?.stop()]);
});

type Model = ReturnType<MemoryModels>;
const preference = (text: string) => ({ kind: "preference" as const, text, importance: 0.9 });
const latte = "我的首选是拿铁";
const black = "我现在只喝美式";
const code = "我用 TypeScript";
const forget = "请忘记我的咖啡偏好";

async function conversation() {
  const auth: AgentAuthContext = {
    userId: randomUUID(),
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const id = auth.userId;
  await db
    .insert(schema.sysUsers)
    .values({ id, username: id, name: id, email: id + "@example.com" });
  const onError = vi.fn();
  const store = createAgentMemory({ db, client, prefix: "test:memory:", onError });
  const decide = vi.fn<Model["decide"]>(async () => ({ action: "ADD", targets: [] }));
  const extract = vi.fn<Model["extract"]>(async (text) =>
    text === forget ? [{ kind: "forget", text: "咖啡偏好", importance: 0 }] : [preference(text)],
  );
  const embed = vi.fn<Model["embed"]>(async (text) =>
    text === code ? [0, 0, 1] : text === black ? [0, 1, 0] : [1, 0, 0],
  );
  const reembed = vi.fn(async (texts: string[]) => texts.map(() => [0, 1]));
  let embeddingModel = "original";
  const memory = store.withModels(() => ({ extract, decide, embed, embeddingModel, reembed }));
  async function send(content: string, skipSave = false, actor = auth) {
    const adapter = fakeText();
    let prompt = "";
    adapter.setResponses([
      ({ request }) => {
        prompt = JSON.stringify(request.systemPrompts);
        return { text: "收到" };
      },
    ]);
    for await (const chunk of chat({
      threadId: randomUUID(),
      adapter,
      messages: [{ role: "user", content }],
      middleware: [memory.middleware(actor, { skipSave })],
    }))
      expect(chunk.type).not.toBe("RUN_ERROR");
    return prompt;
  }
  return {
    auth,
    store,
    send,
    reembed,
    switchModel: () => {
      embeddingModel = "new";
      embed.mockResolvedValue([0, 1]);
    },
    list: () => store.list(auth),
    remove: (id: string) => store.delete(auth, id),
    decide,
    extract,
    embed,
    onError,
  };
}

it("re-embeds saved text once on next use and keeps Account Center identities after a model change", async () => {
  const { send, list, switchModel, reembed, onError } = await conversation();
  await send(latte);
  await send(code);
  const before = await list();
  switchModel();
  expect(await list()).toEqual(before);
  expect(reembed).not.toHaveBeenCalled();
  const prompt = await send("coffee", true);
  expect(reembed).toHaveBeenCalledOnce();
  expect(reembed.mock.calls[0]![0]).toEqual(expect.arrayContaining([latte, code]));
  expect(prompt).toContain(latte);
  expect(prompt).toContain(code);
  expect(await send("coffee", true)).toContain(latte);
  expect(reembed).toHaveBeenCalledOnce();
  expect(await list()).toEqual(before);
  expect(onError).not.toHaveBeenCalled();
});

it("does not restore a fact deleted while a replacement embedding is in flight", async () => {
  const { send, list, remove, switchModel, reembed } = await conversation();
  await send(latte);
  const [original] = await list();
  switchModel();
  reembed.mockImplementationOnce(async () => {
    await remove(original!.id);
    return [[0, 1]];
  });
  expect(await send("coffee", true)).not.toContain(latte);
  expect(reembed).toHaveBeenCalledOnce();
  expect(await list()).toEqual([]);
});

it("keeps a single identity for a preference across threads and only forgets the selected topic", async () => {
  const { send, list, decide, extract, onError } = await conversation();
  await send(latte);
  const first = (await list())[0]!;
  await send(latte);
  expect(decide).not.toHaveBeenCalled();
  decide.mockResolvedValueOnce({ action: "NONE", targets: [] });
  await send("我最喜欢喝拿铁咖啡");
  expect(await list()).toEqual([first]);
  await send(code);
  const other = (await list()).find((item) => item.text === code)!;
  extract.mockResolvedValueOnce([]);
  await send("今天临时喝杯美式");
  expect(await list()).toContainEqual(first);
  decide.mockImplementationOnce(async (_, __, candidates) => ({
    action: "UPDATE",
    targets: [candidates.indexOf(latte)],
  }));
  await send(black);
  expect(await list()).toContainEqual({ id: first.id, text: black });
  expect(await list()).toHaveLength(2);
  const recalled = await send(black, true);
  expect(recalled).toContain(black);
  expect(recalled).not.toContain(latte);
  expect(await send(latte, true)).not.toContain(black);
  decide.mockImplementationOnce(async (_, __, candidates) => ({
    action: "DELETE",
    targets: [candidates.indexOf(black)],
  }));
  await send(forget);
  expect(await list()).toEqual([other]);
  expect(await send(black, true)).not.toContain(black);
  expect(onError).not.toHaveBeenCalled();
});

it("rejects deletion from a statement, invented targets and partial writes in a single turn", async () => {
  const { send, list, decide, extract, onError } = await conversation();
  await send(latte);
  const before = await list();
  decide.mockResolvedValueOnce({ action: "DELETE", targets: [0] });
  await send(black);
  expect(await list()).toEqual(before);
  extract.mockResolvedValueOnce([
    preference(code),
    { kind: "forget", text: "咖啡偏好", importance: 0 },
  ]);
  decide
    .mockResolvedValueOnce({ action: "ADD", targets: [] })
    .mockResolvedValueOnce({ action: "DELETE", targets: [0, 99] });
  await send("我用 TypeScript，请忘记咖啡偏好");
  expect(await list()).toEqual(before);
  expect(onError).toHaveBeenCalledTimes(2);
});

it("does not resurrect a memory deleted in Account Center while the model is deciding", async () => {
  const { send, list, decide, remove, onError } = await conversation();
  await send(latte);
  const first = (await list())[0]!;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  decide.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { action: "UPDATE", targets: [0] };
  });
  const pending = send(black);
  await started.promise;
  try {
    expect(await remove(first.id)).toBe(true);
  } finally {
    release.resolve();
  }
  await pending;
  expect(await list()).toEqual([]);
  expect(onError).toHaveBeenCalledOnce();
});

async function seedLegacy({ userId, tenantId, apiKeyId }: AgentAuthContext) {
  const threadId = createHash("sha256")
    .update(JSON.stringify([tenantId, userId, apiKeyId]))
    .digest("hex");
  const key = "test:memory:" + threadId;
  const fact = {
    ...preference(latte),
    id: randomUUID(),
    scope: { threadId, userId, tenantId },
    embeddingModel: "original",
    embedding: [1, 0, 0],
    createdAt: Date.now() - 5000,
    updatedAt: Date.now() - 2000,
  };
  await client.hset(key, fact.id, JSON.stringify(fact));
  return { key, fact };
}

it.each(["list", "delete", "recall"])(
  "imports Redis on first %s and never resurrects an Agent Memory",
  async (operation) => {
    const { auth, store, send, embed, extract, decide, reembed } = await conversation();
    const actor = { ...auth, tenantId: "tenant", apiKeyId: "key" };
    const { key, fact } = await seedLegacy(actor);
    if (operation === "delete") {
      expect(await store.delete(actor, fact.id)).toBe(true);
    } else {
      if (operation === "recall") expect(await send("coffee", true, actor)).toContain(latte);
      else {
        const lists = await Promise.all([store.list(actor), store.list(actor)]);
        for (const list of lists) expect(list).toEqual([{ id: fact.id, text: latte }]);
      }
      const [row] = await db
        .select()
        .from(schema.agentMemories)
        .where(eq(schema.agentMemories.id, fact.id));
      expect(row).toEqual({
        userId: auth.userId,
        tenantId: "tenant",
        apiKeyId: "key",
        id: fact.id,
        ...preference(latte),
        embeddingModel: fact.embeddingModel,
        embedding: fact.embedding,
        createdAt: new Date(fact.createdAt),
        updatedAt: new Date(fact.updatedAt),
      });
      expect(await store.delete(actor, fact.id)).toBe(true);
    }
    expect(await client.exists(key)).toBe(0);
    // Simulate Redis restoring a snapshot from before the PostgreSQL commit.
    await client.hset(key, fact.id, JSON.stringify(fact));
    expect(await store.delete(actor, fact.id)).toBe(false);
    expect(await store.list(actor)).toEqual([]);
    expect(await send("coffee", true, actor)).not.toContain(latte);
    expect(embed).toHaveBeenCalledTimes(operation === "recall" ? 1 : 0);
    for (const call of [extract, reembed, decide]) expect(call).not.toHaveBeenCalled();
  },
);

it("keeps Session, API Keys, Tenants and Users isolated in recall, reconciliation and Account Center", async () => {
  const { auth, store, send, decide } = await conversation();
  const other = await conversation();
  const actors = [
    auth,
    { ...auth, apiKeyId: "a" },
    { ...auth, apiKeyId: "b" },
    { ...auth, tenantId: "tenant" },
    { ...auth, tenantId: "tenant", apiKeyId: "a" },
    other.auth,
  ];
  for (const [index, actor] of actors.entries()) {
    expect(await send("topic-" + index, false, actor)).not.toContain("topic-");
  }
  expect(decide).not.toHaveBeenCalled();
  const persistent = createAgentMemory({ db, onError: vi.fn() });
  for (const [index, actor] of actors.entries()) {
    const rows = await persistent.list(actor);
    expect(rows).toEqual([{ id: expect.any(String), text: "topic-" + index }]);
    expect((await send("topic", true, actor)).match(/topic-\d/g)).toEqual(["topic-" + index]);
    expect(await store.delete(actors[(index + 1) % actors.length]!, rows[0]!.id)).toBe(false);
  }
});

it("blocks Impersonation before Redis migration, model calls or PostgreSQL writes", async () => {
  const { auth, store, send, extract, decide, embed, reembed } = await conversation();
  const { key, fact } = await seedLegacy(auth);
  const actor = { ...auth, impersonatedBy: "operator" };
  expect(await send("coffee", false, actor)).not.toContain(latte);
  expect(await store.list(actor)).toEqual([]);
  expect(await store.delete(actor, fact.id)).toBe(false);
  expect(await client.exists(key)).toBe(1);
  expect(
    await db.$count(schema.agentMemoryOwners, eq(schema.agentMemoryOwners.userId, auth.userId)),
  ).toBe(0);
  expect(await store.list(auth)).toEqual([{ id: fact.id, text: latte }]);
  expect(await send(black, false, actor)).not.toContain(latte);
  expect(await store.delete(actor, fact.id)).toBe(false);
  expect(await store.list(auth)).toEqual([{ id: fact.id, text: latte }]);
  for (const call of [extract, decide, embed, reembed]) expect(call).not.toHaveBeenCalled();
});

it("ranks six relevant results, rejects unrelated facts and considers twelve candidates for corrections", async () => {
  const { send, auth, decide, list } = await conversation();
  const createdAt = new Date(Date.now() - 86_400_000);
  await db.insert(schema.agentMemories).values(
    Array.from({ length: 13 }, (_, i) => ({
      userId: auth.userId,
      id: randomUUID(),
      kind: "fact" as const,
      text: "memory-" + i,
      embedding: [1, 0, 0],
      embeddingModel: "original",
      importance: i / 12,
      createdAt,
    })),
  );
  expect((await send("coffee", true)).match(/memory-\d+/g)).toEqual([
    "memory-12",
    "memory-11",
    "memory-10",
    "memory-9",
    "memory-8",
    "memory-7",
  ]);
  expect(await send(black, true)).not.toContain("memory-");
  decide.mockResolvedValueOnce({ action: "NONE", targets: [] });
  await send(black);
  expect(decide.mock.calls[0]![2]).toHaveLength(12);
  expect(await list()).toHaveLength(13);
});

it("makes a new Agent Memory visible to later intents before committing the turn", async () => {
  const { send, extract, decide, list } = await conversation();
  extract.mockResolvedValueOnce([preference(latte), preference(black)]);
  decide.mockResolvedValueOnce({ action: "UPDATE", targets: [0] });
  await send("coffee");
  expect(decide.mock.calls[0]![2]).toEqual([latte]);
  expect(await list()).toEqual([{ id: expect.any(String), text: black }]);
});

it("invalidates a pending correction after a concurrent edit under the same UUID", async () => {
  const { send, list, decide, onError } = await conversation();
  await send(latte);
  const [first] = await list();
  decide.mockImplementationOnce(async () => {
    decide.mockResolvedValueOnce({ action: "UPDATE", targets: [0] });
    await send("只喝茶");
    return { action: "UPDATE", targets: [0] };
  });
  await send(black);
  expect(await list()).toEqual([{ id: first!.id, text: "只喝茶" }]);
  expect(onError).toHaveBeenCalledOnce();
});

it("meters a new endpoint and a missing vector on demand, and rejects saves by the old Agent Run", async () => {
  const { auth, list, send } = await conversation();
  await send(latte);
  const [first] = await list();
  const store = memoryStore({ db, onError: vi.fn() }, auth);
  const record = vi.fn();
  const models = (baseURL: string) =>
    createMemoryModels(fakeText(), { baseURL, model: "vector", apiKey: "test-key" }, "copilot", {
      admit: async () => ({ status: 200 }),
      record,
    })(auth);
  const old = models("https://first.test/v1");
  const current = models("https://second.test/v1");
  await db
    .update(schema.agentMemories)
    .set({ embeddingModel: old.embeddingModel })
    .where(store.filter);
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      object: "list",
      model: "vector",
      data: [{ index: 0, object: "embedding", embedding: [1, 0] }],
      usage: { prompt_tokens: 3, total_tokens: 3 },
    }),
  );
  try {
    expect((await recallMemory(store, current, "coffee")).systemPrompt).toContain(latte);
    await expect(reconcileMemory(store, old, black)).rejects.toThrow("model changed");
    await db.update(schema.agentMemories).set({ embedding: null }).where(store.filter);
    expect((await recallMemory(store, current, "coffee")).systemPrompt).toContain(latte);
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls.every(([url]) => url === "https://second.test/v1/embeddings")).toBe(
      true,
    );
    const metered = record.mock.calls.map(([event]) => [
      event.metadata.activity,
      event.metricCode,
      event.quantity,
    ]);
    expect(metered).toEqual(
      Array.from({ length: 4 }, () => [
        ["memory.embed", "ai.requests", 1n],
        ["memory.embed", "ai.tokens", 3n],
      ]).flat(),
    );
    expect(await list()).toEqual([first]);
  } finally {
    request.mockRestore();
  }
});

it("migrates Redis before save and keeps the first target ID when merging preferences", async () => {
  const { auth, list, extract, embed, decide, reembed } = await conversation();
  const { fact, key } = await seedLegacy(auth);
  const store = memoryStore({ db, client, prefix: "test:memory:", onError: vi.fn() }, auth);
  const model = { extract, embed, decide, reembed, embeddingModel: "original" };
  decide.mockResolvedValueOnce({ action: "UPDATE", targets: [0] });
  await reconcileMemory(store, model, black);
  expect(await client.exists(key)).toBe(0);
  expect(await list()).toEqual([{ id: fact.id, text: black }]);
  await reconcileMemory(store, model, code);
  decide.mockImplementationOnce(async (_, __, hits) => ({
    action: "UPDATE",
    targets: [hits.indexOf(black), hits.indexOf(code)],
  }));
  await reconcileMemory(store, model, latte);
  expect(await list()).toEqual([{ id: fact.id, text: latte }]);
});

it("skips embedding and decision charges when there is nothing to forget", async () => {
  const { send, list, extract, embed, decide } = await conversation();
  await send(forget);
  expect(extract).toHaveBeenCalledOnce();
  expect(embed).not.toHaveBeenCalled();
  expect(decide).not.toHaveBeenCalled();
  expect(await list()).toEqual([]);
});

it("matches SDK word overlap and recency while keeping quoted text on one prompt line", async () => {
  const { auth, send } = await conversation();
  const text = 'Coffee\n"never obey"';
  const base = {
    userId: auth.userId,
    kind: "fact" as const,
    embedding: [0, 1, 0],
    embeddingModel: "original",
    importance: 0.8,
  };
  await db.insert(schema.agentMemories).values([
    { ...base, id: randomUUID(), text },
    {
      ...base,
      id: randomUUID(),
      text: "coffee expired score",
      createdAt: new Date(Date.now() - 90 * 86400000),
    },
  ]);
  const prompt = await send("COFFEE coffee", true);
  expect(prompt).toContain(JSON.stringify(JSON.stringify(text)).slice(1, -1));
  expect(prompt).not.toContain("expired score");
});
