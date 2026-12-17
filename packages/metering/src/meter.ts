import { randomUUID } from "node:crypto";

import type { MetricCode } from "./metrics";

export interface Usage {
  userId: string;
  deptId: number | null;
  metricCode: MetricCode;
  quantity: bigint;
  costMicroUsd?: bigint;
  apiKeyId?: string;
  appId?: string;
  agentId?: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
}

export type UsageEvent = Omit<Usage, "quantity" | "costMicroUsd"> & {
  quantity: string;
  costMicroUsd: string;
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
        costMicroUsd: String(usage.costMicroUsd ?? 0n),
      });
    },
  };
}
