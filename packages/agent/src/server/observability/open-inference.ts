import type { Span } from "@opentelemetry/api";
import type { ChatMiddleware, TokenUsage } from "@tanstack/ai";
import { transcriptionActivityType } from "@workspace/shared";

export function openInferenceMiddleware(
  span: Span,
  agentId: string,
  skills: { available: ReadonlySet<string>; loaded: ReadonlySet<string> },
): ChatMiddleware {
  let sawActivity = false,
    sawText = false;
  let prompt = 0,
    completion = 0,
    total = 0,
    cost = 0;
  function add(usage: TokenUsage) {
    prompt += usage.promptTokens;
    completion += usage.completionTokens;
    total += usage.totalTokens;
    cost += usage.cost ?? 0;
  }
  function finish() {
    const loaded = [...skills.loaded];
    span.setAttributes({
      "llm.token_count.prompt": prompt,
      "llm.token_count.completion": completion,
      "llm.token_count.total": total,
      "llm.cost.total": cost,
      "agent.skills": loaded,
      "tag.tags": loaded,
      // Langfuse v6 SkillReference[] over OTLP; never advertise the unfiltered catalog.
      "langfuse.observation.skills_available": JSON.stringify(
        Array.from(skills.available, (name) => ({ name })),
      ),
      "langfuse.trace.tags": loaded,
      "langfuse.observation.metadata": JSON.stringify({ agentId, skills: loaded }),
      "langfuse.observation.usage_details": JSON.stringify({
        input: prompt,
        output: completion,
        total,
      }),
      "langfuse.observation.cost_details": JSON.stringify({ total: cost }),
    });
  }
  return {
    name: "open-inference",
    onStart(ctx) {
      span.setAttributes({
        "openinference.span.kind": "AGENT",
        "agent.id": agentId,
        "session.id": ctx.threadId,
        "agent.run.id": ctx.runId,
        "llm.model_name": ctx.model,
        "langfuse.observation.type": "agent",
        "langfuse.observation.model.name": ctx.model,
      });
    },
    onChunk(_, chunk) {
      if (
        !sawActivity &&
        chunk.type === "ACTIVITY_SNAPSHOT" &&
        chunk.activityType === transcriptionActivityType
      ) {
        span.addEvent("agent.transcription.first_activity");
        sawActivity = true;
      }
      if (!sawText && chunk.type === "TEXT_MESSAGE_CONTENT" && chunk.delta) {
        span.addEvent("agent.model.first_text");
        sawText = true;
      }
    },
    onUsage: (_, usage) => add(usage),
    onSubagentUsage: (_, { usage }) => add(usage),
    onFinish: finish,
    onAbort: finish,
    onError: finish,
  };
}
