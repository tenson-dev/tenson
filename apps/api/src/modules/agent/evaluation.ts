import {
  createScoreBridge,
  evaluateRule,
  judge,
  type AgentRun,
  type AgentScore,
  type Evaluation,
} from "@workspace/agent/server";
import {
  filterDeptIdsInDataScope,
  schema,
  USER_DATA_SCOPE_COLS,
  withDataScope,
  type Database,
} from "@workspace/db";
import { Worker } from "bullmq";
import { inArray } from "drizzle-orm";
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
import type { Metering } from "../metering/policies";
import type { AgentConfig } from "./chat";
import { createAgentMeter } from "./meter";

export function createEvaluations(
  db: Database,
  redis: Redis,
  queueRegistry: QueueRegistry,
  metering?: Metering,
  config?: Pick<AgentConfig, "loadEvaluationModel" | "sampleRate" | "publishScore" | "observers">,
) {
  const queueName = QUEUE_NAMES.AGENT_EVALUATION;
  const queue = createManagedQueueHandle<Evaluation>(redis, queueName, {
    queueRegistry,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  const scope = "agent:evaluation";
  const log = (score: AgentScore) => logger.info({ scope, score }, "Agent score");
  const publish = config?.publishScore ?? createScoreBridge(config?.observers ?? {}, log);
  const meter = createAgentMeter({ db, metering });
  let handle: ManagedWorkerHandle<Evaluation> | undefined;
  let draining = false;
  async function enqueue(event: Evaluation, jobId = crypto.randomUUID()) {
    try {
      // Retry delivery, not model generation: a collector outage must not spend more tokens.
      await queue.getQueue().add(
        event.kind,
        event,
        event.kind === "judge"
          ? {}
          : {
              jobId,
              attempts: 5,
              // Phoenix can only annotate a span after the OTLP batch has arrived.
              delay: config?.observers?.phoenix ? 1200 : 0,
              backoff: { type: "exponential", delay: 1000 },
            },
      );
    } catch (err) {
      logger.warn({ scope, kind: event.kind, err }, "Evaluation queue unavailable");
      if (event.kind === "score") log(event.score);
      if (event.kind === "rule" && !event.scope)
        log({
          ...event.run,
          name: event.rule.name,
          value: evaluateRule(event.rule),
          subjectId: event.subjectId,
        });
    }
  }
  async function processEvent(event: Evaluation, id: string | undefined, lastAttempt: boolean) {
    async function deliver(score: AgentScore) {
      try {
        await publish(score, id);
      } catch (error) {
        if (lastAttempt) log(score);
        throw error;
      }
    }
    if (event.kind === "score") return deliver(event.score);
    const { run } = event;
    if (event.kind === "rule") {
      const { rule, scope, subjectId } = event;
      if (scope && rule.name === "runtime_guard_pass") {
        const allowed = await filterDeptIdsInDataScope(db, scope.actor, scope.departments, {
          allowOwnDeptForSelf: true,
        });
        const visible = scope.users.length
          ? await db.$count(
              schema.sysUsers,
              withDataScope(
                USER_DATA_SCOPE_COLS,
                scope.actor,
                inArray(schema.sysUsers.id, scope.users),
              ),
            )
          : 0;
        if (allowed.size !== scope.departments.length || visible !== scope.users.length)
          rule.violations.push("data_scope");
      }
      return deliver({
        ...run,
        subjectId,
        name: rule.name,
        value: evaluateRule(rule),
        tags: rule.name === "runtime_guard_pass" ? rule.violations : undefined,
      });
    }
    if (!config) return;
    const result = await judge(
      await config.loadEvaluationModel(),
      event.input,
      { ...event.owner, traceId: run.traceId, agentId: run.agentId },
      meter,
    );
    if (result)
      await Promise.all(
        (["relevance", "tool_selection"] as const).map(async (name) => {
          const score = { ...run, name, value: result[name] };
          const jobId = crypto.randomUUID();
          // A closing Worker no longer picks up follow-ups. Deliver before it exits;
          // on collector failure queue only the score, with the same delivery ID.
          if (draining) {
            try {
              await publish(score, jobId);
              return;
            } catch (err) {
              logger.warn({ scope, jobId, err }, "Deferring score delivery during shutdown");
            }
          }
          await enqueue({ kind: "score", score }, jobId);
        }),
      );
  }
  return {
    sampleRate: config?.sampleRate ?? 0.1,
    enqueue,
    exportJobOutcome: (run: AgentRun, jobId: number, status: "completed" | "failed") => {
      return enqueue({
        kind: "rule",
        rule: { name: "task_execution_success", status },
        run,
        subjectId: String(jobId),
      });
    },
    // Only API processes resolve scene models. Standalone Export Job workers only produce events.
    startWorker() {
      if (!config) return;
      if (handle) return handle;
      const worker = new Worker<Evaluation>(
        queueName,
        (job) => processEvent(job.data, job.id, job.attemptsMade + 1 >= (job.opts.attempts ?? 1)),
        {
          prefix: queue.prefix,
          connection: createBullMQConnectionOptions(redis),
          concurrency: 4,
        },
      );
      worker.on("failed", (job, err) =>
        logger.warn({ scope, jobId: job?.id, kind: job?.name, err }, "Evaluation failed"),
      );
      handle = wrapManagedWorker(worker, { queueName, logTag: scope });
      return handle;
    },
    async close() {
      draining = true;
      await handle?.close();
      await queue.close();
    },
  };
}
