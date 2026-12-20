import type { AnyTextAdapter, ReasoningRequest } from "@tanstack/ai";
import { createAnthropicChat } from "@tanstack/ai-anthropic";
import { createGeminiChat } from "@tanstack/ai-gemini";
import { openaiCompatibleText } from "@tanstack/ai-openai/compatible";
import type { schema } from "@tenson/db";

type Assignment = typeof schema.agentModelAssignments.$inferSelect;
export interface LanguageOptions {
  model: string;
  api: NonNullable<Assignment["api"]>;
  reasoningEffort: Assignment["reasoningEffort"];
  baseURL: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
}

// The SDK maps reasoning to each model's native thinking fields. Provider
// modelOptions alone would silently drop the effort on Messages requests.
function nativeAdapter(adapter: AnyTextAdapter, effort: LanguageOptions["reasoningEffort"]) {
  if (!effort) return adapter;
  const reasoning: ReasoningRequest = { level: effort === "none" ? "off" : effort, summary: true };
  const stream = adapter.chatStream.bind(adapter);
  const structured = adapter.structuredOutput.bind(adapter);
  adapter.chatStream = (options) => stream({ ...options, reasoning });
  adapter.structuredOutput = (options) =>
    structured({ ...options, chatOptions: { ...options.chatOptions, reasoning } });
  const structuredStream = adapter.structuredOutputStream?.bind(adapter);
  if (structuredStream)
    adapter.structuredOutputStream = (options) =>
      structuredStream({ ...options, chatOptions: { ...options.chatOptions, reasoning } });
  return adapter;
}

// Registered model IDs may be newer than the SDK's static catalog.
export function createLanguageAdapter({
  model,
  api,
  reasoningEffort,
  baseURL,
  apiKey,
  fetch,
}: LanguageOptions): AnyTextAdapter {
  if (api === "anthropic") {
    return nativeAdapter(
      createAnthropicChat(model as Parameters<typeof createAnthropicChat>[0], apiKey, {
        baseURL: baseURL.replace(/\/v1$/, ""),
        fetch,
        maxRetries: 0,
        logLevel: "off",
      }),
      reasoningEffort,
    );
  }
  if (api === "gemini") {
    // TanStack's REST transport accepts fetch on httpOptions, beyond the Google SDK type.
    const httpOptions = { baseUrl: baseURL, apiVersion: "", fetch };
    return nativeAdapter(
      createGeminiChat(model as Parameters<typeof createGeminiChat>[0], apiKey, {
        httpOptions,
      }),
      reasoningEffort,
    );
  }
  const defaultModelOptions = reasoningEffort
    ? api === "responses"
      ? { reasoning: { effort: reasoningEffort } }
      : { reasoning_effort: reasoningEffort }
    : undefined;
  return openaiCompatibleText(model, {
    baseURL,
    apiKey,
    fetch,
    api,
    maxRetries: 0,
    logLevel: "off",
    defaultModelOptions,
  });
}
