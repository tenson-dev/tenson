import { randomUUID } from "node:crypto";

import type { MetricCode } from "./metrics";

export interface Usage {
  userId: string;
  deptId: number | null;
  metricCode: MetricCode;
  quantity: bigint;
  costMicroUsd?: bigint;
  estimatedCostMicroUsd?: bigint;
  apiKeyId?: string;
  appId?: string;
  agentId?: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
}

export type UsageEvent = Omit<Usage, "quantity" | "costMicroUsd" | "estimatedCostMicroUsd"> & {
  quantity: string;
  costMicroUsd: string;
  estimatedCostMicroUsd: string;
  occurredAt: string;
  idempotencyKey: string;
};

export function createMeter(enqueue: (event: UsageEvent) => Promise<void>) {
  return {
    record(usage: Usage) {
      return enqueue({
        ...usage,
        idempotencyKey: usage.idempotencyKey ?? randomUUID(),
        occurredAt: new Date().toISOString(),
        quantity: String(usage.quantity),
        estimatedCostMicroUsd: String(usage.estimatedCostMicroUsd ?? 0n),
        costMicroUsd: String(usage.costMicroUsd ?? 0n),
      });
    },
  };
}
