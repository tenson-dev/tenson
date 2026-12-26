import type { AgentAuditEvent as AuditEvent } from "@tenson/agent/server";
import { type Database, schema } from "@tenson/db";
import { Worker } from "bullmq";
import type { Redis } from "ioredis";

import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/infra/bullmq";
import { logger } from "../../../lib/infra/observability";

type AgentAuditEvent = AuditEvent & { agentId: string };
export function createAgentAudit(db: Database, redis: Redis, queueRegistry: QueueRegistry) {
  const queueName = QUEUE_NAMES.AGENT_AUDIT;
  const queue = createManagedQueueHandle<AgentAuditEvent>(redis, queueName, {
    queueRegistry,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: "exponential", delay: 500 },
      removeOnComplete: true,
    },
  });
  async function persist({ agentId, ...event }: AgentAuditEvent, timestamp: number) {
    await db
      .insert(schema.sysAuditLogs)
      .values({
        ...event,
        actorType: "agent",
        method: "POST",
        path: `/api/agents/${agentId}/chat`,
        createdAt: new Date(timestamp),
      })
      .onConflictDoNothing();
  }
  let handle: ManagedWorkerHandle<AgentAuditEvent> | undefined;
  return {
    record: async (event: AgentAuditEvent) => {
      const timestamp = Date.now();
      try {
        await queue.getQueue().add("audit", event, { timestamp });
      } catch (err) {
        logger.warn({ scope: "agent:audit", err }, "Audit queue unavailable; persisting directly");
        await persist(event, timestamp);
      }
    },
    startWorker() {
      if (handle) return handle;
      const worker = new Worker<AgentAuditEvent>(
        queueName,
        ({ data, timestamp }) => persist(data, timestamp),
        { prefix: queue.prefix, connection: createBullMQConnectionOptions(redis) },
      );
      worker.on("failed", (job, err) =>
        logger.error(
          { scope: "agent:audit", jobId: job?.id, err },
          "Could not persist agent audit record",
        ),
      );
      handle = wrapManagedWorker(worker, { queueName, logTag: "agent:audit" });
      return handle;
    },
    async close() {
      await handle?.close();
      await queue.close();
    },
  };
}
