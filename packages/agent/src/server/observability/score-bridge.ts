import { z } from "zod";

import type { Rule } from "../evaluators/rules";

export const agentRunSchema = z.object({
  agentId: z.string(),
  threadId: z.string(),
  runId: z.string(),
  traceId: z.string().optional(),
  spanId: z.string().optional(),
});
export type AgentRun = z.output<typeof agentRunSchema>;
export type AgentScore = AgentRun & {
  name: Rule["name"] | "feedback" | "relevance" | "tool_selection";
  value: number;
  tags?: string[];
  comment?: string;
  subjectId?: string;
};
interface Destination {
  url: string;
  authorization?: string;
}
export interface Observers {
  phoenix?: Destination;
  langfuse?: Destination;
}

export function createScoreBridge(
  observers: Observers | (() => Observers),
  log: (score: AgentScore) => void,
  send = fetch,
) {
  async function post(target: Destination, path: string, data: unknown) {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (target.authorization) headers.set("Authorization", target.authorization);
    const response = await send(target.url + path, {
      method: "POST",
      headers,
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Score delivery failed (${response.status})`);
  }
  return async (score: AgentScore, id: string = crypto.randomUUID()) => {
    const { phoenix, langfuse } = typeof observers === "function" ? observers() : observers;
    const { traceId, spanId, name, value, comment, ...metadata } = score;
    if (!traceId || !spanId || (!phoenix && !langfuse)) return log(score);
    const kind =
      name === "feedback"
        ? "HUMAN"
        : name === "relevance" || name === "tool_selection"
          ? "LLM"
          : "CODE";
    await Promise.all([
      phoenix &&
        post(phoenix, "/v1/span_annotations?sync=true", {
          data: [
            {
              span_id: spanId,
              name,
              annotator_kind: kind,
              identifier: metadata.subjectId ?? name,
              result: { score: value, explanation: comment },
              metadata,
            },
          ],
        }),
      langfuse &&
        post(langfuse, "/api/public/scores", {
          id,
          traceId,
          observationId: spanId,
          name,
          value,
          comment,
          metadata,
        }),
    ]);
  };
}
