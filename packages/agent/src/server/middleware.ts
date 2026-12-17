import type { ChatMiddleware, ModelMessage } from "@tanstack/ai";
import { withPersistence, type ChatPersistence } from "@tanstack/ai-persistence";
import { withSkills, type SkillSource } from "@tanstack/ai-skills";
import { withLocks, type LockStore } from "@tanstack/ai/locks";
import { contentGuardMiddleware } from "@tanstack/ai/middlewares";
import type { QuotaDecision, Usage } from "@workspace/metering";
import { maskPhone, REDACTED_VALUE, redactSensitiveText } from "@workspace/shared";

import type { AgentAuthContext, ToolRegistry } from "./registry";

export interface AgentMeter {
  admit: (usage: Usage) => Promise<QuotaDecision>;
  record: (usage: Usage) => void | Promise<void>;
}

export async function meteringMiddleware(
  meter: AgentMeter | undefined,
  auth: AgentAuthContext,
  agentId: string,
  traceId?: string,
) {
  const { userId, deptId, apiKeyId } = auth;
  const dimensions = { userId, deptId, agentId, apiKeyId, traceId };
  const request: Usage = { ...dimensions, metricCode: "ai.requests", quantity: 1n };
  // Admission must run before the first SSE byte, while HTTP can still return 402/429.
  const decision = await meter?.admit(request);
  if (decision && decision.status !== 200) return { decision };
  const recordTokens: NonNullable<ChatMiddleware["onUsage"]> = (ctx, usage) => {
    ctx.defer(
      Promise.resolve(
        meter?.record({
          ...dimensions,
          metricCode: "ai.tokens",
          quantity: BigInt(usage.totalTokens),
          costMicroUsd: BigInt(Math.ceil((usage.cost ?? 0) * 1_000_000)),
        }),
      ),
    );
  };
  const middleware: ChatMiddleware = {
    name: "metering",
    onStart(ctx) {
      ctx.defer(Promise.resolve(meter?.record(request)));
    },
    // onUsage runs before the SDK folds child usage into the parent's RUN_FINISHED.
    onUsage: recordTokens,
    onSubagentUsage: (ctx, { usage }) => recordTokens(ctx, usage),
  };
  return { middleware };
}

export function redactChatText(text: string) {
  return redactSensitiveText(text)
    .replace(/(?:sk-|tak_)[\w-]+/gi, REDACTED_VALUE)
    .replace(/\+?\d(?:[ ().-]?\d){6,14}/g, (phone) => maskPhone(phone) ?? REDACTED_VALUE);
}

function redactMessage(source: ModelMessage): ModelMessage {
  // Private reasoning is neither conversation content nor a client-visible Part.
  const message = source.thinking
    ? { ...source, thinking: undefined, blockOrder: undefined }
    : source;
  if (typeof message.content === "string")
    return { ...message, content: redactChatText(message.content) };
  if (Array.isArray(message.content))
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "text" ? { ...part, content: redactChatText(part.content) } : part,
      ),
    };
  return message;
}

export function composeMiddleware(
  locks: LockStore,
  meter: ChatMiddleware,
  registry: ToolRegistry,
  auth: AgentAuthContext,
  persistence: ChatPersistence,
  cache: ChatMiddleware,
  source?: SkillSource,
) {
  const { messages } = persistence.stores;
  const names = new Set<string>();
  const skills =
    source &&
    withSkills(
      {
        async list() {
          const available = await source.list();
          for (const entry of available) names.add(entry.name);
          return available;
        },
        load: source.load,
      },
      { onLimitExceeded: (entries) => entries.slice(0, 10) },
    );
  return [
    withLocks(locks),
    meter,
    ...(skills ? [skills] : []),
    registry.guard(auth, names),
    {
      name: "private-provider-data",
      onChunk: (_, chunk) => {
        if (chunk.type.startsWith("REASONING_")) return null;
        // Provider errors can quote the request, credentials or internal endpoints.
        if (chunk.type === "RUN_ERROR")
          return { type: chunk.type, message: "Generation failed", timestamp: chunk.timestamp };
      },
    } satisfies ChatMiddleware,
    contentGuardMiddleware({
      strategy: "buffered",
      bufferSize: 64,
      rules: [{ fn: redactChatText }],
    }),
    cache,
    // History comes from the model transcript, not the filtered delivery chunks.
    withPersistence({
      stores: {
        ...persistence.stores,
        messages: {
          ...messages,
          saveThread: (id, rows) => messages.saveThread(id, rows.map(redactMessage)),
        },
      },
    }),
  ];
}
