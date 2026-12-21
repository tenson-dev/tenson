import { randomUUID } from "node:crypto";

import { schema, type Database } from "@tenson/db";
import { Worker } from "bullmq";
import { and, eq, exists, gt, or, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/bullmq";
import { DomainError } from "../../../lib/errors";
import type { MailNotificationAdapter } from "../../../lib/mail";
import { logger } from "../../../lib/observability";
import { REDIS_KEY_PREFIXES } from "../../../lib/redis-namespaces";
import type { AgentConfig, AgentServices } from "../chat";
import { executeAutomation } from "./execution";

const { agentAutomations: rules, agentRuns: runs, agentInterrupts: interrupts } = schema;
const queueName = QUEUE_NAMES.AGENT_AUTOMATIONS;
type Trigger =
  | { automationId: number; triggerType: "scheduled"; runAt?: string }
  | { automationId: number; triggerType: "manual"; skipDelivery: boolean; updatedAt: string };
const lockKey = (id: number) => REDIS_KEY_PREFIXES.agent + "automation:" + id;
const release = `if redis.call("get",KEYS[1])==ARGV[1] then return redis.call("del",KEYS[1]) end return 0`;
const claim = `if redis.call("get",KEYS[1])==ARGV[1] then return redis.call("set",KEYS[1],ARGV[2],"PX",ARGV[3]) end return nil`;

export function createAutomationQueue(
  db: Database,
  redis: Redis,
  queueRegistry: QueueRegistry,
  config: AgentConfig,
  mailer: () => MailNotificationAdapter | undefined,
  services: () => AgentServices,
) {
  const locks = redis as Redis & {
    claimAutomation(
      key: string,
      reservation: string,
      token: string,
      ttl: number,
    ): Promise<string | null>;
    releaseAutomation(key: string, token: string): Promise<number>;
  };
  if (!locks.claimAutomation) {
    redis.defineCommand("claimAutomation", { numberOfKeys: 1, lua: claim });
    redis.defineCommand("releaseAutomation", { numberOfKeys: 1, lua: release });
  }
  const handle = createManagedQueueHandle<Trigger>(redis, queueName, {
    queueRegistry,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: 100, attempts: 1 },
  });
  let worker: ManagedWorkerHandle<Trigger> | undefined;
  async function sync(id: number) {
    const queue = handle.getQueue();
    const key = String(id);
    // Mutations and startup can race across processes. Re-read committed state in synchronization order.
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${"agent-automation:" + id},0))`,
      );
      const [rule] = await tx
        .select({
          pattern: rules.cronExpression,
          tz: rules.timezone,
          trigger: rules.triggerType,
          runAt: rules.runAt,
        })
        .from(rules)
        .where(and(eq(rules.id, id), eq(rules.status, "enabled")));
      const existing = await queue.getJobScheduler(key);
      const jobId = "once-" + key;
      const delayed = await queue.getJob(jobId);
      const runAt = rule?.runAt?.toISOString();
      if (
        delayed &&
        (delayed.data.triggerType !== "scheduled" || delayed.data.runAt !== runAt) &&
        !(await delayed.isActive())
      )
        await delayed.remove();
      if (!rule || rule.trigger === "once") {
        if (existing) await queue.removeJobScheduler(key);
        if (rule)
          await queue.add(
            "once",
            { automationId: id, triggerType: "scheduled", runAt },
            { jobId, delay: Math.max(0, rule.runAt!.getTime() - Date.now()), removeOnFail: true },
          );
        return;
      }
      if (
        existing?.pattern === rule.pattern &&
        existing.tz === rule.tz &&
        existing.template?.data?.automationId === id
      )
        return;
      await queue.upsertJobScheduler(
        key,
        { pattern: rule.pattern, tz: rule.tz },
        {
          name: "scheduled",
          data: { automationId: id, triggerType: "scheduled" },
        },
      );
    });
  }
  async function reconcile() {
    const queue = handle.getQueue();
    const [enabled, scheduled] = await Promise.all([
      db.select({ id: rules.id }).from(rules).where(eq(rules.status, "enabled")),
      queue.getJobSchedulers(0, -1, true),
    ]);
    const ids = new Set(enabled.map((x) => x.id));
    for (const { key } of scheduled) {
      const id = Number(key);
      if (Number.isSafeInteger(id) && String(id) === key) ids.add(id);
      else await queue.removeJobScheduler(key);
    }
    for (const id of ids) await sync(id);
  }
  async function busy(id: number) {
    const [active] = await db
      .select({ id: runs.runId })
      .from(runs)
      .where(
        and(
          eq(runs.automationId, id),
          or(
            eq(runs.status, "running"),
            // A resumed generation has its own Run. Only unresolved approvals keep the original busy.
            and(
              eq(runs.status, "interrupted"),
              exists(
                db
                  .select({ id: interrupts.interruptId })
                  .from(interrupts)
                  .where(
                    and(
                      eq(interrupts.runId, runs.runId),
                      eq(interrupts.status, "pending"),
                      gt(interrupts.expiresAt, sql`now()`),
                    ),
                  ),
              ),
            ),
          ),
        ),
      )
      .limit(1);
    return Boolean(active);
  }
  function logOverlap(automationId: number, triggerType: Trigger["triggerType"]) {
    logger.info(
      { scope: "agent:automations", automationId, triggerType },
      "Skipping overlapping Agent Automation",
    );
  }
  function conflict(id: number): never {
    logOverlap(id, "manual");
    throw DomainError.conflict("errors.automationBusy");
  }
  async function trigger(rule: typeof rules.$inferSelect, skipDelivery: boolean) {
    const { id } = rule;
    const token = randomUUID();
    // Reserve before enqueue, so a second caller sees a conflict even before the Worker creates the Run.
    if (!(await redis.set(lockKey(id), token, "PX", rule.timeoutMs + 60000, "NX")))
      return conflict(id);
    try {
      if (await busy(id)) return conflict(id);
      await handle.getQueue().add(
        "manual",
        {
          automationId: id,
          triggerType: "manual",
          updatedAt: rule.updatedAt.toISOString(),
          skipDelivery,
        },
        { jobId: token },
      );
    } catch (error) {
      await locks.releaseAutomation(lockKey(id), token);
      throw error;
    }
  }
  async function start() {
    if (worker) return;
    await reconcile();
    const consumer = new Worker<Trigger>(
      queueName,
      async (job, _, abort) => {
        const { data } = job;
        const { automationId: id, triggerType } = data;
        const token = randomUUID();
        const key = lockKey(id);
        const [rule] = await db.select().from(rules).where(eq(rules.id, id));
        if (!rule || (triggerType === "scheduled" && rule.status !== "enabled")) return;
        // A delayed job may already be active while the User changes the schedule.
        if (data.triggerType === "scheduled" && data.runAt !== rule.runAt?.toISOString()) return;
        const once = rule.triggerType === "once" && triggerType === "scheduled";
        const ttl = rule.timeoutMs + 60000;
        const acquired =
          triggerType === "manual"
            ? await locks.claimAutomation(key, job.id!, token, ttl)
            : await redis.set(key, token, "PX", ttl, "NX");
        async function skipOverlap() {
          // A skipped one-time occurrence must not replay on the next reconciliation.
          if (once)
            await db
              .update(rules)
              .set({ status: "paused" })
              .where(
                and(eq(rules.id, id), eq(rules.status, "enabled"), eq(rules.runAt, rule!.runAt!)),
              );
          logOverlap(id, triggerType);
        }
        if (!acquired) return skipOverlap();
        try {
          if (await busy(id)) return await skipOverlap();
          if (data.triggerType === "manual" && rule.updatedAt.toISOString() !== data.updatedAt)
            return;
          const [current] = await db
            .update(rules)
            .set({ lastTriggeredAt: new Date(), ...(once ? { status: "paused" as const } : {}) })
            .where(
              and(
                eq(rules.id, id),
                once ? eq(rules.status, "enabled") : undefined,
                sql`date_trunc('milliseconds',${rules.updatedAt})=${rule.updatedAt.toISOString()}::timestamptz`,
              ),
            )
            .returning();
          if (!current) return;
          const signal = AbortSignal.any([
            AbortSignal.timeout(current.timeoutMs),
            ...(abort ? [abort] : []),
          ]);
          await executeAutomation(
            services(),
            config,
            mailer(),
            rule,
            triggerType,
            data.triggerType === "manual" && data.skipDelivery,
            signal,
          );
        } finally {
          await locks.releaseAutomation(key, token);
        }
      },
      { prefix: handle.prefix, connection: createBullMQConnectionOptions(redis), concurrency: 8 },
    );
    consumer.on("failed", (job) =>
      logger.warn({ automationId: job?.data.automationId }, "Agent Automation failed"),
    );
    worker = wrapManagedWorker(consumer, { queueName, logTag: "agent:automations" });
    await worker.waitUntilReady();
  }
  return {
    getQueue: handle.getQueue,
    sync,
    reconcile,
    trigger,
    start,
    async close() {
      await worker?.close();
      await handle.close();
    },
  };
}
