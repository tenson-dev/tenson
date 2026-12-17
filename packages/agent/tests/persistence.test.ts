import { Readable } from "node:stream";

import { runPersistenceConformance } from "@tanstack/ai-persistence/testkit";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createDb, createDbPool, migrateDatabase, schema, type DbPool } from "@workspace/db";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { threadLocks } from "../src/server/delivery";
import { createChatPersistence, type StoreOptions } from "../src/server/persistence";

let postgres: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
let cache: Awaited<ReturnType<RedisContainer["start"]>>;
let redis: Redis;
let pool: DbPool;
const objects = new Map<string, string | Uint8Array>();
function makeStore(onError?: StoreOptions["onError"], storage?: Partial<StoreOptions["storage"]>) {
  return createChatPersistence({
    onError,
    db: createDb(pool),
    redis,
    prefix: "test:",
    owner: { userId: "alice", agentId: "assistant" },
    storage: {
      async putObject({ key, body }) {
        objects.set(key, body);
      },
      async readObject(key) {
        return Readable.from([Buffer.from(objects.get(key)!)]);
      },
      async deleteObject(key) {
        objects.delete(key);
      },
      ...storage,
    },
  });
}
let store: ReturnType<typeof createChatPersistence>;
beforeAll(async () => {
  [postgres, cache] = await Promise.all([
    new PostgreSqlContainer("postgres:17-alpine").start(),
    new RedisContainer("redis:7-alpine").start(),
  ]);
  redis = new Redis(cache.getConnectionUrl());
  pool = createDbPool(postgres.getConnectionUri());
  const db = createDb(pool);
  await migrateDatabase(db);
  await db
    .insert(schema.sysUsers)
    .values({ id: "alice", username: "alice", name: "Alice", email: "alice@example.com" });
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
