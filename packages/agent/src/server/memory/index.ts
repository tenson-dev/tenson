import { memoryMiddleware } from "@tanstack/ai-memory";

import { redactChatText } from "../execution/middleware";
import type { AgentAuthContext } from "../tools/registry";
import { memoryError } from "./errors";
import type { MemoryModels } from "./models";
import { recallMemory } from "./recall";
import { reconcileMemory } from "./reconcile";
import { memoryStore, type Owner, type StoreOptions } from "./store";

export type ScheduleMemorySave = (task: (signal: AbortSignal) => Promise<void>) => void;

export interface MemoryPolicy {
  readonly recallTopK?: number;
  readonly minScore?: number;
  readonly recencyHalfLifeSeconds?: number;
  readonly maxExtractPerTurn?: number;
  readonly maxItemsPerOwner?: number;
}

export function createAgentMemory(options: StoreOptions) {
  const { onError } = options;
  return {
    withModels(models: MemoryModels, policy?: MemoryPolicy) {
      return {
        middleware(
          auth: AgentAuthContext,
          {
            skipSave = false,
            scheduleSave,
          }: { skipSave?: boolean; scheduleSave?: ScheduleMemorySave } = {},
        ) {
          const store = memoryStore(options, auth);
          const model = models(auth);
          const middleware = memoryMiddleware({
            scope: store.scope,
            adapter: {
              id: "pgvector",
              async recall(_, query, context) {
                if (auth.impersonatedBy) return { systemPrompt: "" };
                try {
                  return await recallMemory(
                    store,
                    model,
                    redactChatText(query),
                    context?.signal,
                    policy,
                  );
                } catch (error) {
                  const safe = memoryError("recall", error, context?.signal);
                  onError(safe);
                  throw safe;
                }
              },
              async save(_, turn) {
                if (skipSave || auth.impersonatedBy) return [];
                const message = redactChatText(turn.user);
                const save = async (signal?: AbortSignal) => {
                  try {
                    await reconcileMemory(store, model, message, signal, policy);
                    return [{ ok: true }];
                  } catch (cause) {
                    const error = memoryError("reconcile", cause, signal);
                    onError(error);
                    return [{ ok: false, error: error.message }];
                  }
                };
                if (!scheduleSave) return save();
                scheduleSave(async (signal) => {
                  await save(signal);
                });
                return [];
              },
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

export { MemoryError } from "./errors";
export { deleteApiKeyMemories } from "./store";
