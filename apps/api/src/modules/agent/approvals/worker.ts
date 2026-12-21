import type { QueuedApproval } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import { agentJobPayloadSchema } from "@tenson/shared";
import { Worker } from "bullmq";
import { and, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";

import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/bullmq";
import { getSystemRegionalPreferences } from "../../../lib/i18n";
import type { MailNotificationAdapter } from "../../../lib/mail";
import { logger } from "../../../lib/observability";
import { createDefinitionRuntime, type AgentConfig, type AgentServices } from "../chat";
import { resolveAgent } from "../definitions/access";
import { checkApprover, executionPrincipal, queuedKey } from "./decision";
import { notifyApproval, type NotifyJob } from "./notification";
import { approvalRows } from "./service";

const interrupts = schema.agentInterrupts;
type ApprovalJob = ResumeJob | NotifyJob;
type ResumeJob = { id: string; key: string; sessionId: string };

async function resume(
  runtime: AgentServices,
  config: AgentConfig,
  { id, key, sessionId }: ResumeJob,
  signal: AbortSignal,
) {
  const { db } = runtime;
  const [row] = await db.transaction((tx) =>
    approvalRows(tx).where(eq(interrupts.interruptId, id)).for("update", { of: interrupts }),
  );
  if (!row || row.interrupt.idempotencyKey !== queuedKey(key) || row.interrupt.status !== "pending")
    return;
  // The SDK consumes a generation as one batch. Earlier decisions remain reserved until the last sibling arrives.
  const siblings = await db
    .select({
      interruptId: interrupts.interruptId,
      approverId: interrupts.approverId,
      idempotencyKey: interrupts.idempotencyKey,
      decision: interrupts.decision,
      decisionReason: interrupts.decisionReason,
      editedArgs: interrupts.editedArgs,
    })
    .from(interrupts)
    .where(
      and(
        eq(interrupts.runId, row.interrupt.runId),
        eq(interrupts.threadId, row.interrupt.threadId),
        eq(interrupts.kind, "tool-approval"),
        eq(interrupts.status, "pending"),
      ),
    );
  if (!siblings.length || siblings.some((s) => !s.idempotencyKey?.startsWith(queuedKey(""))))
    return;
  try {
    const inbox = new Map<string, QueuedApproval>();
    for (const s of siblings) {
      const { actor } = await db.transaction((tx) =>
        checkApprover(tx, runtime, s.approverId!, s.interruptId),
      );
      inbox.set(s.interruptId, {
        actor,
        key: s.idempotencyKey!,
        approved: s.decision === "approved",
        reason: s.decisionReason ?? undefined,
        editedArgs: s.editedArgs ?? undefined,
      });
    }
    const owner = await executionPrincipal(runtime, row, sessionId);
    const definition = await resolveAgent(db, owner, row.agentId);
    let recipientIds: string[] | undefined;
    if (row.jobLogId) {
      const { sysJobLogs, sysJobs } = schema;
      const [source] = await db
        .select({ payload: sysJobs.payload })
        .from(sysJobLogs)
        .innerJoin(sysJobs, eq(sysJobs.id, sysJobLogs.jobId))
        .where(eq(sysJobLogs.id, row.jobLogId));
      const target = agentJobPayloadSchema.safeParse(source?.payload).data?.delivery?.notice;
      if (target?.enabled) recipientIds = target.recipientUserIds;
    }
    const agent = createDefinitionRuntime(runtime, config, owner, definition, { recipientIds });
    const preferences = await getSystemRegionalPreferences(runtime.settings);
    const status = await agent.resumeApprovals(
      { threadId: row.interrupt.threadId, inbox, signal },
      { ...owner, preferences, requestedAt: Date.now() },
    );
    if (status !== 200) throw new Error("Approval resume rejected: " + status);
  } catch (error) {
    // A dispatch exchanges these tokens atomically in reserveRun. Never reopen a dispatched write.
    await db
      .update(interrupts)
      .set({
        decision: null,
        decisionReason: null,
        approverId: null,
        decidedAt: null,
        editedArgs: null,
        idempotencyKey: null,
      })
      .where(
        and(
          eq(interrupts.status, "pending"),
          inArray(
            interrupts.idempotencyKey,
            siblings.map((s) => s.idempotencyKey!),
          ),
        ),
      );
    throw error;
  }
}
export function createApprovalQueue(
  redis: Redis,
  queueRegistry: QueueRegistry,
  config: AgentConfig,
  mailer: () => MailNotificationAdapter | undefined,
  services: () => AgentServices,
) {
  const queueName = QUEUE_NAMES.AGENT_APPROVALS;
  const queue = createManagedQueueHandle<ApprovalJob>(redis, queueName, {
    queueRegistry,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  let handle: ManagedWorkerHandle<ApprovalJob> | undefined;
  return {
    allowedHosts: config.mcpAllowedHosts,
    async notify(id: string, delay: number, recipientIds?: string[]) {
      await queue
        .getQueue()
        .add(
          "notify",
          { id, recipientIds },
          { delay, attempts: 3, backoff: { type: "exponential", delay: 1000 } },
        );
    },
    async resume(id: string, key: string, sessionId: string) {
      await queue.getQueue().add("resume", { id, key, sessionId }, { jobId: key });
    },
    startWorker() {
      if (handle) return handle;
      const worker = new Worker<ApprovalJob>(
        queueName,
        async ({ data }, _, signal) => {
          const stop = AbortSignal.any([AbortSignal.timeout(300000), ...(signal ? [signal] : [])]);
          if ("key" in data) await resume(services(), config, data, stop);
          else await notifyApproval(services(), config, data, mailer(), stop);
        },
        { prefix: queue.prefix, connection: createBullMQConnectionOptions(redis) },
      );
      worker.on("failed", (job) =>
        logger.warn({ scope: "agent:approvals", jobId: job?.id }, "Approval processing failed"),
      );
      handle = wrapManagedWorker(worker, { queueName, logTag: "agent:approvals" });
      return handle;
    },
    async close() {
      await handle?.close();
      await queue.close();
    },
  };
}
