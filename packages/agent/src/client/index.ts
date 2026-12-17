import { type AnyClientTool, fetchServerSentEvents } from "@tanstack/ai-client";

export type { MessagePart, UIMessage } from "@tanstack/ai-client";
export { parsePartialJSON, toolDefinition } from "@tanstack/ai/client";
export { approvalSchema, defineFormInterrupt } from "../interrupts";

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
  const connection = fetchServerSentEvents(url, {
    credentials: "include",
    headers: { "X-Agent-Delivery": "durable" },
    cancelUrl: `${url}?cancel=1`,
  });
  const connect = connection.connect;
  connection.connect = (messages, data, signal, run) =>
    connect(
      messages,
      data,
      signal,
      run.resume?.length
        ? { ...run, headers: { ...run.headers, "Idempotency-Key": crypto.randomUUID() } }
        : run,
    );
  return {
    connection,
    persistence: true as const,
    tools: clientTools,
  };
}
