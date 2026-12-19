import type { ChatMiddleware, ModelMessage } from "@tanstack/ai";
import { clearToolResults, evictOldest, withCompaction } from "@tanstack/ai-compaction";

import type { AgentProfile } from "./registry";

export const CONTEXT_TOKENS = 16_000;

// Core 1.15 exposes providerMessages but not optimize(). Project completed,
// read-only chains only; unknown, mixed and approval calls stay paired verbatim.
export function optimize(profile: AgentProfile, maxTokens = CONTEXT_TOKENS): ChatMiddleware[] {
  const safe = new Set(
    profile.tools
      .filter(({ tool, riskLevel }) => riskLevel === "read" && !tool.needsApproval)
      .map(({ tool }) => tool.name),
  );
  const protectedCall = (message: ModelMessage) =>
    message.toolCalls?.some((call) => !safe.has(call.function.name));
  const project: ChatMiddleware = {
    name: "optimize",
    onConfig(ctx, config) {
      if (ctx.phase === "init") return;
      const messages = config.providerMessages ?? config.messages;
      const current = messages.findLastIndex((message) => message.role === "user");
      const projected: ModelMessage[] = [];
      for (let i = 0; i < messages.length; i++) {
        const message = messages[i]!;
        const calls = message.toolCalls;
        if (calls?.length && i + calls.length < current && !protectedCall(message)) {
          const results = messages.slice(i + 1, i + 1 + calls.length);
          if (
            calls.every(({ id }) =>
              results.some((row) => row.role === "tool" && row.toolCallId === id),
            )
          ) {
            const summary = calls.map((call) => call.function.name).join(", ");
            projected.push({ role: "assistant", content: `[Completed: ${summary}]` });
            if (message.content) projected.push({ role: "assistant", content: message.content });
            i += calls.length;
            continue;
          }
        }
        projected.push(message);
      }
      return { providerMessages: projected };
    },
  };
  const clear = clearToolResults({ keepRecentToolResults: 1 });
  const compact = withCompaction({
    maxTokens,
    // No strategyKey: recompute the cheap projection rather than persisting a
    // second, unredacted copy of provider messages in the metadata store.
    async strategy(messages, ctx) {
      // The active question and its reads form one chain. Clearing a result here
      // also removes the only position where a run-local excerpt can be projected.
      const current = messages.findLastIndex((message) => message.role === "user");
      const pinned = new Set<ModelMessage>(current < 0 ? [] : messages.slice(current));
      const ids = new Set<string>();
      for (const message of messages) {
        if (protectedCall(message)) {
          pinned.add(message);
          for (const call of message.toolCalls!) ids.add(call.id);
        }
        if (message.toolCallId && ids.has(message.toolCallId)) pinned.add(message);
      }
      const eligible = messages.filter((row) => !pinned.has(row));
      const cleared = await clear(eligible, ctx);
      let index = 0;
      const working = cleared
        ? messages.map((row) => (pinned.has(row) ? row : cleared[index++]!))
        : messages;
      const size = working.reduce((n, row) => n + ctx.estimate(row), 0);
      if (cleared && size <= ctx.maxTokens) return [...working];
      // A forced overflow retry can be below the local estimate's threshold.
      const evict = evictOldest({
        keepRecentTokens: Math.floor(Math.min(size, ctx.maxTokens) / 2),
      });
      const next = await evict(working, ctx);
      if (!next) return cleared ? [...working] : null;
      const retained = new Set(next);
      return [next[0]!, ...working.filter((row) => pinned.has(row) || retained.has(row))];
    },
  });
  return [project, compact];
}
