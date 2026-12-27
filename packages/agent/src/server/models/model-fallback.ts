import { addAbortListener } from "node:events";

import type { AdapterYieldChunk, AnyTextAdapter, ModelMessage } from "@tanstack/ai";
import type { modelFallbackReasons } from "@tenson/shared";

import type { ModelPricing } from "../../usage";
import type { ResolvedAgentModel } from "../execution/protocol";
import type { LanguageOptions } from "./language-adapter";

export type ModelCandidate = ResolvedAgentModel & {
  modelName: string;
  api: LanguageOptions["api"];
  connectionId: string;
  supportsVision: boolean;
  contextWindow?: number;
  pricing?: ModelPricing;
  fetch: typeof globalThis.fetch;
  create(fetch: typeof globalThis.fetch): AnyTextAdapter;
};
// Each adapter belongs to one run. Read the winning candidate at usage time,
// since the SDK still identifies a fallback stream by its primary model.
export type RunAdapter = AnyTextAdapter & {
  currentModel?: () => ModelCandidate;
};
export type ModelFailure = {
  modelId: string;
  reason: (typeof modelFallbackReasons)[number];
};
export type OnModelFallback = (
  model: ResolvedAgentModel,
  failures: ModelFailure[],
) => Promise<void | ModelMessage[]>;

const networkCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_SOCKET",
]);

function networkFailure(error: unknown) {
  if (!(error instanceof Error)) return false;
  // Native fetch rejects with TypeError. The pinned Node transport reports socket codes.
  if (error instanceof TypeError && error.message === "fetch failed") return true;
  return [error, error.cause].some(
    (cause) =>
      cause !== null &&
      typeof cause === "object" &&
      "code" in cause &&
      networkCodes.has(String(cause.code)),
  );
}

// SDKs can turn the same HTTP failure into an exception or a RUN_ERROR.
// Classify it at the transport boundary, before provider details are discarded.
function attemptFor(
  candidate: ModelCandidate,
  timeoutMs: number | null,
  caller?: AbortSignal | null,
) {
  const timeout = timeoutMs ? new AbortController() : undefined;
  let timer = timeoutMs
    ? setTimeout(() => {
        timeout?.abort(new DOMException("Model attempt timed out", "TimeoutError"));
      }, timeoutMs)
    : undefined;
  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  }
  let failure: ModelFailure["reason"] | undefined;
  const adapter = candidate.create(async (input, init) => {
    const signal = AbortSignal.any([
      ...(caller ? [caller] : []),
      ...(timeout ? [timeout.signal] : []),
      ...(init?.signal ? [init.signal] : []),
    ]);
    signal.throwIfAborted();
    const stop = Promise.withResolvers<never>();
    using _ = addAbortListener(signal, () => stop.reject(signal.reason));
    try {
      const response = await Promise.race([
        candidate.fetch(input, { ...init, signal }),
        stop.promise,
      ]);
      if (response.status === 429) failure = "rateLimit";
      else if (response.status >= 500) failure = "serverError";
      if (!response.ok || !response.body) return response;
      // A socket may close after headers, before the first usable delta.
      const relay = new TransformStream<Uint8Array, Uint8Array>();
      void response.body.pipeTo(relay.writable, { signal }).catch(() => {
        failure = "network";
      });
      return new Response(relay.readable, { status: response.status, headers: response.headers });
    } catch (error) {
      // Policy rejections and invalid credentials must not trigger another destination.
      if (networkFailure(error)) failure = "network";
      throw error;
    }
  });
  return {
    adapter,
    clearTimer,
    reason() {
      if (caller?.aborted) return;
      return timeout?.signal.aborted ? "timeout" : failure;
    },
  };
}

function canReplay(messages: ModelMessage[], candidate: ModelCandidate) {
  // Provider file handles are scoped to the original connection and access version.
  return messages.every(
    ({ content }) =>
      !Array.isArray(content) ||
      content.every(
        (part) => part.type !== "document" && (part.type !== "image" || candidate.supportsVision),
      ),
  );
}

export function createFallbackAdapter(
  primary: ModelCandidate,
  backups: ModelCandidate[],
  timeoutMs: number | null,
  onFallback?: OnModelFallback,
): RunAdapter {
  let current = primary;
  const currentModel = () => current;
  const first = primary.create(primary.fetch);
  if (!backups.length && !timeoutMs) return Object.assign(first, { currentModel });
  // A chat adapter belongs to one Agent Run. Tool continuations must stay on
  // the same provider once any part of that turn has been committed.
  let pinned: ModelCandidate | undefined;
  return {
    currentModel,
    kind: "text",
    name: first.name,
    model: first.model,
    provider: first.provider,
    api: first.api,
    inputModalities: first.inputModalities,
    supportsFileSources: first.supportsFileSources,
    "~types": first["~types"],
    async *chatStream(options) {
      const candidates = pinned
        ? [pinned]
        : [primary, ...backups.filter((item) => canReplay(options.messages, item))];
      const failures: ModelFailure[] = [];
      for (const [index, candidate] of candidates.entries()) {
        current = candidate;
        const signal = options.request?.signal;
        signal?.throwIfAborted();
        let messages = options.messages;
        if (index) {
          const { modelId, modelName, connectionId, api, reasoningEffort } = candidate;
          const projected = await onFallback?.(
            { modelId, modelName, connectionId, api, reasoningEffort },
            failures,
          );
          if (projected) {
            if (!canReplay(projected, candidate))
              throw new Error("Unsupported attachment for fallback model");
            messages = projected;
          }
        }
        const attempt = attemptFor(candidate, timeoutMs, signal);
        const { adapter } = attempt;
        const pending: AdapterYieldChunk[] = [];
        try {
          for await (const chunk of adapter.chatStream({
            ...options,
            messages,
            model: candidate.modelName,
            modelOptions: adapter.defaultModelOptions,
          })) {
            if (
              !pinned &&
              chunk.type === "RUN_ERROR" &&
              attempt.reason() &&
              index + 1 < candidates.length
            )
              break;
            if (
              !pinned &&
              index + 1 < candidates.length &&
              (chunk.type === "RUN_STARTED" ||
                chunk.type === "TEXT_MESSAGE_START" ||
                chunk.type.startsWith("REASONING_") ||
                (chunk.type === "TEXT_MESSAGE_CONTENT" && !chunk.delta))
            ) {
              pending.push(chunk);
              continue;
            }
            if (!pinned) {
              pinned = candidate;
              attempt.clearTimer();
              yield* pending;
              pending.length = 0;
            }
            yield chunk;
          }
        } catch (cause) {
          if (pinned || !attempt.reason() || index + 1 === candidates.length) throw cause;
        } finally {
          attempt.clearTimer();
        }
        const reason = attempt.reason();
        if (pinned || !reason || index + 1 === candidates.length) {
          yield* pending;
          return;
        }
        failures.push({ modelId: candidate.modelId, reason });
      }
    },
    // Memory and evaluation have independent, non-streaming structured calls.
    async structuredOutput(options) {
      const candidates = [primary, ...backups];
      for (const [index, candidate] of candidates.entries()) {
        current = candidate;
        const signal = options.chatOptions.request?.signal;
        signal?.throwIfAborted();
        const attempt = attemptFor(candidate, timeoutMs, signal);
        const { adapter } = attempt;
        try {
          return await adapter.structuredOutput({
            ...options,
            chatOptions: {
              ...options.chatOptions,
              model: candidate.modelName,
              modelOptions: adapter.defaultModelOptions,
            },
          });
        } catch (error) {
          if (!attempt.reason() || index + 1 === candidates.length) throw error;
        } finally {
          attempt.clearTimer();
        }
      }
      throw new Error("Missing model assignment");
    },
  };
}
