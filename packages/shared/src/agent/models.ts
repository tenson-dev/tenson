export const agentModelApis = ["responses", "chat-completions", "anthropic", "gemini"] as const;
export const modelFallbackReasons = ["rateLimit", "serverError", "network", "timeout"] as const;
type ModelApi = (typeof agentModelApis)[number];

export function modelProtocols(provider: string): readonly ModelApi[] {
  if (provider === "anthropic") return ["anthropic"];
  if (provider === "gemini") return ["gemini", "chat-completions"];
  return ["responses", "chat-completions"];
}
