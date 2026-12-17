import { createHash } from "node:crypto";

import { memoryMiddleware, type MemoryScope } from "@tanstack/ai-memory";
import { redis, type RedisLike } from "@tanstack/ai-memory/redis";
import type { Redis } from "ioredis";

import { redactChatText } from "../middleware";
import type { AgentAuthContext } from "../registry";

type Owner = Pick<AgentAuthContext, "userId" | "tenantId" | "apiKeyId" | "impersonatedBy">;

export function createAgentMemory({
  client,
  prefix,
  capacity = 50,
  ttlMs = 30 * 86_400_000,
  onError,
}: {
  client: Redis;
  prefix: string;
  capacity?: number;
  ttlMs?: number;
  onError: (cause: unknown) => void;
}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isSafeInteger(ttlMs) || ttlMs < 1)
    throw new RangeError("Invalid memory policy");

  function bind({ userId, tenantId, apiKeyId }: Owner) {
    // A stable, private memory thread spans conversations. An API Key cannot read
    // Session memories or another key's memories, but shares the same User cap.
    const owner = createHash("sha256")
      .update(JSON.stringify([tenantId, userId]))
      .digest("hex");
    const threadId = createHash("sha256")
      .update(JSON.stringify([owner, apiKeyId]))
      .digest("hex");
    const scope: MemoryScope = { threadId, userId, tenantId };
    const root = `${prefix}${owner}:`;
    const index = `${root}recent`;
    const records = `${root}${threadId}`;
    const record = (id: string) => `${records}:record:${id}`;

    // The adapter uses unique record IDs. Back its index with a bounded list so
    // concurrent writers trim atomically, before any in-process ranking/MGET.
    const store: RedisLike = {
      get: (key) => client.get(key),
      set: (key, value) => client.set(key, value, "PX", ttlMs),
      del: (...keys) => client.unlink(keys).catch(onError),
      mget: (...keys) => client.mget(keys),
      async sadd(_, ...ids) {
        const result = await client
          .multi()
          .lpush(index, ...ids.map(record))
          .lrange(index, capacity, -1)
          .ltrim(index, 0, capacity - 1)
          .pexpire(index, ttlMs)
          .exec();
        if (!result) throw new Error("Memory transaction aborted");
        for (const [err] of result) if (err) throw err;
        const evicted = (result[1]![1] as string[]).filter((key) => key.startsWith(root));
        if (evicted.length) await client.unlink(evicted).catch(onError);
      },
      async smembers() {
        const keys = await client.lrange(index, 0, capacity - 1);
        const start = record("");
        return keys.filter((key) => key.startsWith(start)).map((key) => key.slice(start.length));
      },
      srem: (_, ...ids) =>
        Promise.all(ids.map((id) => client.lrem(index, 0, record(id)))).catch(onError),
    };
    const adapter = redis({ redis: store, prefix: records, minScore: 0.1 });
    return { scope, adapter, index, record };
  }
  return {
    middleware(auth: AgentAuthContext, { skipSave = false } = {}) {
      const { adapter, scope } = bind(auth);
      const middleware = memoryMiddleware({
        scope,
        adapter: {
          id: adapter.id,
          recall: adapter.recall,
          // Never save generated replies (including any tool results) as User facts.
          save: (identity, turn) =>
            skipSave || auth.impersonatedBy
              ? Promise.resolve([])
              : adapter.save(identity, {
                  user: redactChatText(turn.user).slice(0, 512),
                  assistant: "",
                }),
        },
        onSave({ receipts }) {
          if (receipts.some((receipt) => !receipt.ok)) onError(new Error("Memory save failed"));
        },
      });
      // Do not transport the SDK's diagnostic snapshot or recall query to the browser.
      return { ...middleware, onChunk: undefined };
    },
    async list(auth: Owner) {
      const { adapter, scope } = bind(auth);
      const facts = await adapter.listFacts!(scope);
      return facts.map(({ id, text }) => ({ id, text }));
    },
    async delete(auth: Owner, id: string) {
      if (auth.impersonatedBy) return false;
      const { index, record } = bind(auth);
      const key = record(id);
      if (!(await client.lrem(index, 0, key))) return false;
      await client.unlink(key).catch(onError);
      return true;
    },
  };
}

export type AgentMemory = ReturnType<typeof createAgentMemory>;
