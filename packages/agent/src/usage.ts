import type { TokenUsage } from "@tanstack/ai";
import type { QuotaDecision, Usage } from "@workspace/metering";

export interface AgentMeter {
  admit: (usage: Usage) => Promise<QuotaDecision>;
  record: (usage: Usage) => void | Promise<void>;
}

export function tokenUsage(request: Usage, usage: TokenUsage): Usage {
  return {
    ...request,
    metricCode: request.metricCode === "ai.requests" ? "ai.tokens" : request.metricCode,
    quantity: BigInt(usage.totalTokens),
    costMicroUsd: BigInt(Math.ceil((usage.cost ?? 0) * 1_000_000)),
  };
}
