import { addAbortListener } from "node:events";

import {
  chat,
  fromSpecTokenUsage,
  createLanguageAdapter,
  type LanguageOptions,
} from "@tenson/agent/server";
import type { SSEStreamingApi } from "hono/streaming";

import { streamDebugEvent, type StreamDebugBody, type StreamDebugEvent } from "./debug-schema";

function sampling(
  api: LanguageOptions["api"],
  provider: string,
  { temperature, topP, maxTokens }: StreamDebugBody,
) {
  if (api === "gemini") return { temperature, topP, maxOutputTokens: maxTokens };
  const limit =
    api === "responses"
      ? "max_output_tokens"
      : provider === "openai"
        ? "max_completion_tokens"
        : "max_tokens";
  return { temperature, top_p: topP, [limit]: maxTokens };
}

function redactDelta(value: string, secret: string) {
  const parts = value.split(secret);
  const last = parts.at(-1)!;
  // Only a suffix matching a key prefix can continue in the next delta. Release short,
  // unrelated replies immediately, even if the gateway pauses before its next event.
  let cut = Math.max(0, last.length - secret.length + 1);
  while (cut < last.length && !secret.startsWith(last.slice(cut))) cut++;
  parts[parts.length - 1] = last.slice(0, cut);
  return { delta: parts.join("[redacted]"), pending: last.slice(cut) };
}

export async function streamDebug(
  stream: SSEStreamingApi,
  signal: AbortSignal,
  {
    options,
    provider,
    apiKey,
  }: { options: LanguageOptions; provider: string; apiKey: string | undefined },
  body: StreamDebugBody,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  stream.onAbort(abort);
  using _ = addAbortListener(signal, abort);
  const stopped = () => signal.aborted || stream.aborted || stream.closed;
  async function write(event: StreamDebugEvent) {
    if (stopped()) return;
    await stream.writeSSE({
      event: event.type,
      data: JSON.stringify(streamDebugEvent.parse(event)),
    });
    if (stopped()) abort();
  }
  let channel: "text" | "reasoning" = "text";
  let pending = "";
  async function flush() {
    if (!pending) return;
    const delta = pending;
    pending = "";
    await write({ type: channel, delta });
  }
  try {
    if (stopped()) return;
    const adapter = createLanguageAdapter(options);
    const start = performance.now();
    let ttftMs: number | undefined;
    for await (const chunk of chat({
      adapter,
      threadId: crypto.randomUUID(),
      debug: false,
      stream: true,
      messages: body.messages,
      systemPrompts: body.systemPrompt ? [body.systemPrompt] : [],
      modelOptions: sampling(options.api, provider, body),
      abortController: controller,
    })) {
      if (stopped()) return;
      if (chunk.type === "TEXT_MESSAGE_CONTENT" || chunk.type === "REASONING_MESSAGE_CONTENT") {
        if (!chunk.delta) continue;
        if (chunk.delta.trim()) ttftMs ??= Math.round(performance.now() - start);
        const type = chunk.type === "TEXT_MESSAGE_CONTENT" ? "text" : "reasoning";
        if (channel !== type) await flush();
        channel = type;
        let delta = chunk.delta;
        if (apiKey) ({ delta, pending } = redactDelta(pending + delta, apiKey));
        if (delta) await write({ type, delta });
      } else if (chunk.type === "RUN_ERROR") break;
      else if (chunk.type === "RUN_FINISHED" && ttftMs !== undefined) {
        const elapsedMs = Math.round(performance.now() - start);
        await flush();
        const generationMs = elapsedMs - ttftMs;
        const usage = Array.isArray(chunk.usage) ? fromSpecTokenUsage(chunk.usage) : chunk.usage;
        const inputTokens = usage?.promptTokens ?? null;
        const outputTokens = usage?.completionTokens ?? null;
        const totalTokens = usage?.totalTokens ?? null;
        await write({
          type: "done",
          ttftMs,
          elapsedMs,
          tokensPerSecond:
            outputTokens && generationMs > 0 ? (outputTokens * 1000) / generationMs : null,
          usage: { inputTokens, outputTokens, totalTokens },
        });
        return;
      }
    }
  } catch {
    // Both SDK exceptions and in-band error frames may contain gateway headers or private URLs.
  } finally {
    abort();
  }
  await flush();
  await write({ type: "error" });
}
