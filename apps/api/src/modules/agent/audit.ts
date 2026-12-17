import type { AgentAuditEvent } from "@workspace/agent/server";
import { type Database, schema } from "@workspace/db";
import { Worker } from "bullmq";
import type { Redis } from "ioredis";

import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../lib/bullmq";
import { logger } from "../../lib/observability";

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
  let handle: ManagedWorkerHandle<AgentAuditEvent> | undefined;
  return {
    record: async (event: AgentAuditEvent) => {
      await queue.getQueue().add("audit", event);
    },
    startWorker() {
      if (handle) return handle;
      const worker = new Worker<AgentAuditEvent>(
        queueName,
        async ({ data, timestamp }) => {
          await db
            .insert(schema.sysAuditLogs)
            .values({
              ...data,
              actorType: "agent",
              method: "POST",
              path: "/api/agents/copilot/chat",
              createdAt: new Date(timestamp),
            })
            .onConflictDoNothing();
        },
        { prefix: queue.prefix, connection: createBullMQConnectionOptions(redis) },
      );
      worker.on("failed", (job) =>
        logger.error(
          { scope: "agent:audit", jobId: job?.id },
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
