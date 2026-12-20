import { memoryMiddleware } from "@tanstack/ai-memory";

import { redactChatText } from "../middleware";
import type { AgentAuthContext } from "../registry";
import type { MemoryModels } from "./models";
import { recallMemory } from "./recall";
import { reconcileMemory } from "./reconcile";
import { memoryStore, type Owner, type StoreOptions } from "./store";

export function createAgentMemory(options: StoreOptions) {
  const { onError } = options;
  return {
    withModels(models: MemoryModels) {
      return {
        middleware(auth: AgentAuthContext, { skipSave = false } = {}) {
          const store = memoryStore(options, auth);
          const model = models(auth);
          const middleware = memoryMiddleware({
            scope: store.scope,
            adapter: {
              id: "pgvector",
              async recall(_, query, context) {
                if (auth.impersonatedBy) return { systemPrompt: "" };
                try {
                  return await recallMemory(store, model, redactChatText(query), context?.signal);
                } catch (error) {
                  onError(new Error("Memory recall failed"));
                  throw error;
                }
              },
              async save(_, turn) {
                if (skipSave || auth.impersonatedBy) return [];
                await reconcileMemory(store, model, redactChatText(turn.user));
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
      return memoryStore(options, auth).list();
    },
    async delete(auth: Owner, id: string) {
      if (auth.impersonatedBy) return false;
      return memoryStore(options, auth).delete(id);
    },
  };
}

export type AgentMemory = ReturnType<ReturnType<typeof createAgentMemory>["withModels"]>;
