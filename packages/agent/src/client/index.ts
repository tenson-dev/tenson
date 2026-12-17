import { type AnyClientTool, fetchServerSentEvents } from "@tanstack/ai-client";

export type { MessagePart, UIMessage } from "@tanstack/ai-client";
export { parsePartialJSON, toolDefinition } from "@tanstack/ai/client";

export function createAgentClient<const Tools extends readonly AnyClientTool[] = readonly []>({
  baseUrl = "",
  agentId,
  clientTools,
}: {
  baseUrl?: string;
  agentId: string;
  clientTools?: Tools;
}) {
  const url = `${baseUrl}/api/agents/${encodeURIComponent(agentId)}/chat`;
  return {
    connection: fetchServerSentEvents(url, {
      credentials: "include",
      headers: { "X-Agent-Delivery": "durable" },
      cancelUrl: `${url}?cancel=1`,
    }),
    persistence: true as const,
    tools: clientTools,
  };
}
