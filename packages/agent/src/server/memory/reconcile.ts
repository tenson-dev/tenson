import { randomUUID } from "node:crypto";

import type { MemoryScope } from "@tanstack/ai-memory";
import { redis, type RedisLike } from "@tanstack/ai-memory/redis";
import type { Redis } from "ioredis";

import { redactChatText } from "../middleware";
import type { MemoryModels } from "./models";

type Model = ReturnType<MemoryModels>;

// The SDK reads values by record:<uuid> and indexes them by bare UUID.
// A snapshot also lets later intents in the same turn see earlier changes.
export function memoryStore(records: Map<string, string>): RedisLike {
  const id = (key: string) => key.slice(key.lastIndexOf(":") + 1);
  const get = (key: string) => records.get(id(key)) ?? null;
  return {
    get: async (key) => get(key),
    mget: async (...keys) => keys.map(get),
    smembers: async () => [...records.keys()],
    set: async (key, value) => records.set(id(key), value),
    sadd: async () => 0,
    del: async (...keys) => keys.forEach((key) => records.delete(id(key))),
    srem: async (_, ...ids) => ids.forEach((key) => records.delete(key)),
  };
}

async function plan(
  records: Map<string, string>,
  scope: MemoryScope,
  model: Model,
  message: string,
  intents: Awaited<ReturnType<Model["extract"]>>,
) {
  const store = memoryStore(records);
  for (const input of intents) {
    const intent = { ...input, text: redactChatText(input.text) };
    const forgetting = intent.kind === "forget";
    if (forgetting && !records.size) continue;
    const embedding = await model.embed(intent.text);
    // Do not apply the chat relevance cutoff here: a contradiction or an old
    // preference can score below it. Only the decision model can confirm a match.
    const matcher = redis({
      redis: store,
      embedder: { embed: async () => embedding },
      minScore: 0,
      topK: 12,
    });
    const { fragments = [] } = await matcher.recall(scope, intent.text);
    if (!forgetting && fragments.some((item) => item.text === intent.text)) continue;
    const { action, targets } = fragments.length
      ? await model.decide(
          message,
          intent,
          fragments.map((item) => item.text),
        )
      : { action: "ADD", targets: [] };
    if (action === "NONE") continue;

    // Untrusted model output never supplies a Redis key or an arbitrary record ID.
    if (forgetting !== (action === "DELETE") || (action === "ADD") !== (targets.length === 0))
      throw new Error("Invalid memory operation");
    const ids = [...new Set(targets)].map((index) => {
      const candidate = fragments[index];
      if (!candidate) throw new Error("Invalid memory target");
      return candidate.source;
    });
    for (const id of ids) records.delete(id);
    if (action === "DELETE") continue;
    const id = ids[0] ?? randomUUID();
    // SDK ranking reads createdAt. A corrected preference starts a new recency
    // window but keeps its public identity in Account Center.
    const now = Date.now();
    records.set(
      id,
      JSON.stringify({ id, scope, ...intent, embedding, createdAt: now, updatedAt: now }),
    );
  }
}

export async function reconcileMemory(
  client: Redis,
  key: string,
  scope: MemoryScope,
  model: Model,
  message: string,
) {
  // WATCH is connection-scoped. A concurrent edit or manual deletion must
  // invalidate the whole plan rather than let stale decisions overwrite it.
  const connection = client.duplicate({ retryStrategy: () => null });
  try {
    await connection.watch(key);
    const intents = await model.extract(message);
    if (!intents.length) return;
    const before = new Map(Object.entries(await connection.hgetall(key)));
    const after = new Map(before);
    await plan(after, scope, model, message, intents);
    const removed = [...before.keys()].filter((id) => !after.has(id));
    const changed = [...after].filter(([id, value]) => before.get(id) !== value);
    if (!removed.length && !changed.length) return;
    const tx = connection.multi();
    if (removed.length) tx.hdel(key, ...removed);
    if (changed.length) tx.hset(key, Object.fromEntries(changed));
    const result = await tx.exec();
    if (!result) throw new Error("Memory changed during reconciliation");
    for (const [error] of result) if (error) throw error;
  } finally {
    connection.disconnect();
  }
}
