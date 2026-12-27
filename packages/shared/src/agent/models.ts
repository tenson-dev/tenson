export const agentModelApis = ["responses", "chat-completions", "anthropic", "gemini"] as const;
export const modelFallbackReasons = ["rateLimit", "serverError", "network", "timeout"] as const;
export type AgentModelApi = (typeof agentModelApis)[number];

export function modelProtocols(provider: string): readonly AgentModelApi[] {
  if (provider === "anthropic") return ["anthropic"];
  if (provider === "gemini") return ["gemini", "chat-completions"];
  return ["responses", "chat-completions"];
}

export function defaultModelProtocol(provider: string): AgentModelApi {
  return modelProtocols(provider)[0]!;
}

export function resolveModelProtocol(provider: string, api?: AgentModelApi | null): AgentModelApi {
  const supported = modelProtocols(provider);
  return api && supported.includes(api) ? api : supported[0]!;
}
