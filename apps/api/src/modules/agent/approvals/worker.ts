import type { QueuedApproval } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import type { AutomationRunContext } from "@tenson/shared";
import { Worker } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";

import { getSystemRegionalPreferences } from "../../../lib/http/i18n";
import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/infra/bullmq";
import type { MailNotificationAdapter } from "../../../lib/infra/mail";
import { logger } from "../../../lib/infra/observability";
import { runAutomationTurn, type AutomationOptionsLoader } from "../automations/execution";
import { createDefinitionRuntime, type AgentConfig, type AgentServices } from "../chat/runtime";
import { resolveAgent } from "../definitions/access";
import { loadAgentRunPolicy } from "../policy/settings";
import { queuedBatch } from "./batch";
import { checkApprover, executionPrincipal } from "./decision";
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
  mailer: MailNotificationAdapter | undefined,
) {
  const { db } = runtime;
  const [row] = await db.transaction((tx) =>
    approvalRows(tx).where(eq(interrupts.interruptId, id)).for("update", { of: interrupts }),
  );
  if (
    !row ||
    (row.automation &&
      (!row.rule || row.rule.userId !== row.userId || row.rule.agentSlug !== row.agentId))
  )
    return;
  const batch = await queuedBatch(db, row.interrupt, key);
  if (!batch) return;
  const { siblings, release } = batch;
  const rule = row.rule;
  const preferences = await getSystemRegionalPreferences(runtime.settings);
  const stop = AbortSignal.any([signal, AbortSignal.timeout(rule?.timeoutMs ?? 300000)]);
  const run = async (options?: AutomationOptionsLoader, automation?: AutomationRunContext) => {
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
    const [definition, runPolicy, automationOpts] = await Promise.all([
      resolveAgent(db, owner, row.agentId),
      loadAgentRunPolicy(runtime.settings),
      options ? options() : Promise.resolve({}),
    ]);
    const agent = createDefinitionRuntime(runtime, config, owner, definition, {
      ...automationOpts,
      runPolicy,
    });
    return agent.runBackground(
      { threadId: row.interrupt.threadId, inbox, signal: stop, automation },
      {
        ...owner,
        preferences: rule ? { ...preferences, timezone: rule.timezone } : preferences,
        requestedAt: Date.now(),
      },
    );
  };
  if (rule) {
    return runAutomationTurn({
      runtime,
      rule,
      mailer,
      signal: stop,
      locale: preferences.locale,
      run,
      resume: { context: row.automation, parentRunId: row.interrupt.runId, release },
    });
  }
  try {
    const result = await run();
    if ("rejected" in result) throw new Error("Approval resume rejected: " + result.rejected);
    if (result.status !== "completed" && result.status !== "interrupted")
      throw new Error("Approval resume failed");
  } catch (error) {
    await release();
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
    async notify(id: string, delay: number) {
      await queue
        .getQueue()
        .add(
          "notify",
          { id },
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
          if ("key" in data)
            await resume(
              services(),
              config,
              data,
              signal ?? new AbortController().signal,
              mailer(),
            );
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
