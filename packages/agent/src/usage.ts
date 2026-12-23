import type { TokenUsage } from "@tanstack/ai";
import {
  estimateTokenCost,
  type TokenPrices,
  type QuotaDecision,
  type Usage,
} from "@tenson/metering";

export interface AgentMeter {
  admit: (usage: Usage) => Promise<QuotaDecision>;
  record: (usage: Usage) => void | Promise<void>;
}

export type ModelPricing = TokenPrices & { modelId: string };
export function tokenUsage(request: Usage, usage: TokenUsage, pricing?: ModelPricing): Usage {
  return {
    ...request,
    metricCode: request.metricCode === "ai.requests" ? "ai.tokens" : request.metricCode,
    quantity: BigInt(usage.totalTokens),
    ...(pricing && {
      estimatedCostMicroUsd: estimateTokenCost(usage, pricing),
      metadata: {
        ...request.metadata,
        ...pricing,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      },
    }),
    costMicroUsd: BigInt(Math.ceil((usage.cost ?? 0) * 1_000_000)),
  };
}
