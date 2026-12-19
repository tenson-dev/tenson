import { createHash } from "node:crypto";

import { memoryMiddleware, type MemoryScope } from "@tanstack/ai-memory";
import { redis } from "@tanstack/ai-memory/redis";
import type { Redis } from "ioredis";

import { redactChatText } from "../middleware";
import type { AgentAuthContext } from "../registry";
import type { MemoryModels } from "./models";
import { memoryStore, recallStore, reconcileMemory } from "./reconcile";

type Owner = Pick<AgentAuthContext, "userId" | "tenantId" | "apiKeyId" | "impersonatedBy">;

export function createAgentMemory({
  client,
  prefix,
  onError,
}: {
  client: Redis;
  prefix: string;
  onError: (cause: unknown) => void;
}) {
  function bind({ userId, tenantId, apiKeyId }: Owner) {
    const threadId = createHash("sha256")
      .update(JSON.stringify([tenantId, userId, apiKeyId]))
      .digest("hex");
    const scope: MemoryScope = { threadId, userId, tenantId };
    const key = prefix + threadId;
    async function snapshot() {
      return memoryStore(new Map(Object.entries(await client.hgetall(key))));
    }
    return { scope, key, snapshot };
  }

  return {
    withModels(models: MemoryModels) {
      return {
        middleware(auth: AgentAuthContext, { skipSave = false } = {}) {
          const { scope, key } = bind(auth);
          const model = models(auth);
          const middleware = memoryMiddleware({
            scope,
            adapter: {
              id: "redis",
              async recall(identity, query, context) {
                try {
                  if (auth.impersonatedBy || !(await client.hlen(key))) return { systemPrompt: "" };
                  // Recency and importance alone can contribute 0.25 even for unrelated text.
                  const adapter = redis({
                    redis: await recallStore(client, key, model, context?.signal),
                    embedder: model,
                    minScore: 0.35,
                  });
                  return await adapter.recall(identity, redactChatText(query), context);
                } catch (error) {
                  onError(new Error("Memory recall failed"));
                  throw error;
                }
              },
              async save(identity, turn) {
                if (skipSave || auth.impersonatedBy) return [];
                await reconcileMemory(client, key, identity, model, redactChatText(turn.user));
                return [{ ok: true }];
              },
            },
            onSave({ receipts }) {
              if (receipts.some((receipt) => !receipt.ok)) onError(new Error("Memory save failed"));
            },
          });
          // Keep diagnostic snapshots and recall queries off the browser transport.
          return { ...middleware, onChunk: undefined };
        },
      };
    },
    async list(auth: Owner) {
      if (auth.impersonatedBy) return [];
      const { scope, snapshot } = bind(auth);
      const facts = await redis({ redis: await snapshot() }).listFacts!(scope);
      return facts
        .sort((a, b) => b.createdAt!.localeCompare(a.createdAt!))
        .map(({ id, text }) => ({ id, text }));
    },
    async delete(auth: Owner, id: string) {
      if (auth.impersonatedBy) return false;
      return (await client.hdel(bind(auth).key, id)) === 1;
    },
  };
}

export type AgentMemory = ReturnType<ReturnType<typeof createAgentMemory>["withModels"]>;
