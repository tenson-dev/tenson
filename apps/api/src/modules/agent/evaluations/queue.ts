import {
  createScoreBridge,
  evaluateRule,
  judge,
  redactChatText,
  type AgentRun,
  type AgentScore,
  type Evaluation,
} from "@tenson/agent/server";
import {
  filterDeptIdsInDataScope,
  schema,
  USER_DATA_SCOPE_COLS,
  withDataScope,
  type Database,
} from "@tenson/db";
import { Worker } from "bullmq";
import { eq, inArray, sql } from "drizzle-orm";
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
import type { Metering } from "../../metering/policies";
import type { SettingsReader } from "../../settings/reader";
import type { AgentConfig } from "../chat/runtime";
import { createAgentMeter } from "../observability/meter";
import { loadAgentEvaluationPolicy } from "../policy/settings";

export function createEvaluations(
  db: Database,
  redis: Redis,
  queueRegistry: QueueRegistry,
  metering: Metering,
  config?: Pick<AgentConfig, "loadEvaluationModel" | "publishScore" | "observers">,
  settings?: SettingsReader,
) {
  const queueName = QUEUE_NAMES.AGENT_EVALUATION;
  const queue = createManagedQueueHandle<Evaluation>(redis, queueName, {
    queueRegistry,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  const scope = "agent:evaluation";
  const log = (score: AgentScore) => logger.info({ scope, score }, "Agent score");
  const configuredObservers = config?.observers;
  const getObservers =
    typeof configuredObservers === "function"
      ? configuredObservers
      : () => configuredObservers ?? {};
  const publish = config?.publishScore ?? createScoreBridge(getObservers, log);
  const meter = createAgentMeter({ db, metering, settings });
  let handle: ManagedWorkerHandle<Evaluation> | undefined;
  let draining = false;
  async function enqueue(event: Evaluation, jobId: string = crypto.randomUUID()) {
    try {
      // Retry delivery, not model generation: a collector outage must not spend more tokens.
      await queue.getQueue().add(
        event.kind,
        event,
        event.kind === "judge"
          ? { jobId }
          : {
              jobId,
              attempts: 5,
              // Phoenix can only annotate a span after the OTLP batch has arrived.
              delay: getObservers().phoenix ? 1200 : 0,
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
  async function persist(
    score: AgentScore,
    deliveryId: string,
    evaluatorModel?: string,
    passThreshold = 0.5,
  ) {
    const { agentRuns: runs, agentEvaluations: evaluations } = schema;
    // Read immutable execution-time ownership from agent_runs so thread deletion
    // or subsequent Department transfers cannot drop or skew Data Scope attribution.
    const [context] = await db
      .select({
        definitionVersionId: runs.definitionVersionId,
        definitionVersionNumber: runs.definitionVersionNumber,
        userId: runs.userId,
        deptId: runs.deptId,
        modelId: sql<string | null>`${runs.details}->>'modelId'`,
        modelName: sql<string | null>`${runs.details}->>'modelName'`,
      })
      .from(runs)
      .where(eq(runs.runId, score.runId));
    const { name, value, subjectId, agentId, threadId, runId, tags, comment } = score;
    const source =
      name === "feedback"
        ? "feedback"
        : name === "relevance" || name === "tool_selection"
          ? "judge"
          : "rule";
    // A delivery retry must not change either the original score or its Data Scope.
    await db
      .insert(evaluations)
      .values({
        ...context,
        deliveryId,
        runId,
        threadId,
        agentId,
        source,
        name,
        subjectId,
        score: value,
        passed: value >= (source === "judge" ? passThreshold : 0.5),
        tags,
        comment: comment && redactChatText(comment),
        evaluatorModel,
      })
      .onConflictDoNothing({ target: evaluations.deliveryId });
  }
  async function processEvent(event: Evaluation, id: string, lastAttempt: boolean) {
    const evalPolicy = settings ? await loadAgentEvaluationPolicy(settings) : undefined;
    const passThreshold = evalPolicy?.passThreshold ?? 0.5;
    async function deliver(score: AgentScore) {
      try {
        await persist(
          score,
          id,
          event.kind === "score" ? event.evaluatorModel : undefined,
          passThreshold,
        );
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
    const adapter = await config.loadEvaluationModel();
    const result = await judge(
      adapter,
      event.input,
      { ...event.owner, traceId: run.traceId, agentId: run.agentId },
      meter,
      undefined,
      evalPolicy?.judge,
    );
    if (result)
      await Promise.all(
        (["relevance", "tool_selection"] as const).map(async (name) => {
          const score = { ...run, name, value: result[name] };
          const jobId = `${id}-${name}`;
          const evaluatorModel = adapter.currentModel?.().modelName ?? adapter.model;
          // A closing Worker no longer picks up follow-ups. Deliver before it exits;
          // on collector failure queue only the score, with the same delivery ID.
          if (draining) {
            try {
              await persist(score, jobId, evaluatorModel, passThreshold);
              await publish(score, jobId);
              return;
            } catch (err) {
              logger.warn({ scope, jobId, err }, "Deferring score delivery during shutdown");
            }
          }
          await enqueue({ kind: "score", score, evaluatorModel }, jobId);
        }),
      );
  }
  return {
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
        (job) => processEvent(job.data, job.id!, job.attemptsMade + 1 >= (job.opts.attempts ?? 1)),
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
