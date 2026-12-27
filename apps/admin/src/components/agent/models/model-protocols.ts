import type { ApiComponents } from "@tenson/api-client";

export const protocolLabels = {
  responses: "Responses",
  "chat-completions": "Chat Completions",
  anthropic: "Anthropic Messages",
  gemini: "Gemini",
} satisfies Record<
  NonNullable<ApiComponents["schemas"]["AgentModelScenes"]["chat"]>["api"],
  string
>;
