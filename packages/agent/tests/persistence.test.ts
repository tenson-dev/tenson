import { Readable } from "node:stream";

import { runPersistenceConformance } from "@tanstack/ai-persistence/testkit";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createDb, createDbPool, migrateDatabase, schema, type DbPool } from "@workspace/db";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createChatPersistence } from "../src/server/persistence";

let postgres: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
let cache: Awaited<ReturnType<RedisContainer["start"]>>;
let redis: Redis;
let pool: DbPool;
const objects = new Map<string, string | Uint8Array>();
function makeStore() {
  return createChatPersistence({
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
  store = makeStore();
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
