import { chat, judge, meteringMiddleware, redactChatText } from "@tenson/agent/server";
import { schema, withDataScope } from "@tenson/db";
import { hasPermissions, PERMISSIONS, type EvaluationCase } from "@tenson/shared";
import { Worker } from "bullmq";
import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  QUEUE_NAMES,
  wrapManagedWorker,
  type QueueRegistry,
} from "../../../lib/infra/bullmq";
import { logger } from "../../../lib/infra/observability";
import type { ApiRuntime } from "../../../lib/runtime/api";
import type { SettingsReader } from "../../settings/reader";
import { registeredFor, visibleTo } from "../definitions/access";
import type { AgentModelSource } from "../models/runtime";
import { createAgentMeter } from "../observability/meter";
import { agentPrincipal } from "../policy/principal";
import { loadAgentEvaluationPolicy } from "../policy/settings";
import { regressionTarget } from "./target";

const { agentEvalRuns: runs, agentEvalRunItems: items, agentEvalDatasets: datasets } = schema;
type Task = { id: string; apiKeyId?: string };
type Result = Pick<typeof items.$inferSelect, "ruleScore" | "judgeScore" | "status">;
function progress(results: Result[], passThreshold = 0.5) {
  const average = (key: "ruleScore" | "judgeScore") => {
    const values = results.map((row) => row[key]).filter((v) => v !== null);
    return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
  };
  return {
    completedCases: results.length,
    passedCases: results.filter(
      (row) =>
        row.status === "completed" &&
        row.ruleScore === 1 &&
        (row.judgeScore === null || row.judgeScore >= passThreshold),
    ).length,
    avgRuleScore: average("ruleScore"),
    avgJudgeScore: average("judgeScore"),
  };
}
function needsJudge(item: EvaluationCase) {
  return !!item.referenceAnswer && item.useJudge !== false;
}

export function createDatasetWorker(
  deps: Pick<ApiRuntime, "db" | "authzService" | "redis" | "metering"> & {
    queueRegistry: QueueRegistry;
    models: AgentModelSource;
    settings?: SettingsReader;
  },
) {
  const { db, redis, queueRegistry, models } = deps;
  const meter = createAgentMeter(deps);
  const queueName = QUEUE_NAMES.AGENT_EVAL_DATASET_RUNS;
  const queue = createManagedQueueHandle<Task>(redis, queueName, {
    queueRegistry,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });
  let worker: ReturnType<typeof wrapManagedWorker<Task>> | undefined;

  async function fail(id: string, errorMessage: "access" | "execution") {
    await db
      .update(runs)
      .set({ status: "failed", errorMessage, finishedAt: new Date() })
      .where(and(eq(runs.id, id), inArray(runs.status, ["queued", "running"])));
  }
  async function execute({ id, apiKeyId }: Task) {
    const [run] = await db
      .select()
      .from(runs)
      .where(and(eq(runs.id, id), inArray(runs.status, ["queued", "running"])));
    if (!run) return;
    const userId = run.createdBy;
    if (!userId) return fail(id, "access");
    const actor = await db.transaction((tx) => agentPrincipal(tx, deps, { userId, apiKeyId }));
    if (
      !actor ||
      actor.deptId !== run.deptId ||
      !hasPermissions(actor.permissions, actor.isSuperAdmin, PERMISSIONS.AGENT_EVALUATION_RUN) ||
      !(await db.$count(
        datasets,
        withDataScope(datasets, actor, eq(datasets.id, run.datasetId), isNull(datasets.deletedAt)),
      )) ||
      // Recheck operational access without requiring the frozen draft to still exist.
      !(await db.$count(
        schema.agentDefinitions,
        and(
          eq(schema.agentDefinitions.slug, run.agentSlug),
          run.isDraft ? registeredFor(actor) : visibleTo(actor),
        ),
      ))
    )
      return fail(id, "access");
    if (run.promptSnapshot === null) {
      logger.warn(
        { scope: "agent:evaluations", evalRunId: id, reason: "missing_prompt_snapshot" },
        "Skipping legacy evaluation run without frozen prompt snapshot",
      );
      return fail(id, "execution");
    }
    const evalPolicy = deps.settings ? await loadAgentEvaluationPolicy(deps.settings) : undefined;
    const passThreshold = evalPolicy?.passThreshold ?? 0.5;
    const { config, systemPrompt, pinnedTarget } = regressionTarget(run);
    const { adapter, evaluator } = await models.loadRegressionModels(
      config,
      run.cases.some(needsJudge),
      pinnedTarget,
    );
    const [claimed] = await db
      .update(runs)
      .set({ status: "running", startedAt: run.startedAt ?? new Date() })
      .where(and(eq(runs.id, id), eq(runs.status, run.status)))
      .returning({ id: runs.id });
    if (!claimed) return;
    // BullMQ can reclaim a stalled batch. Committed cases have already been billed.
    const previous = await db
      .select({
        caseId: items.caseId,
        ruleScore: items.ruleScore,
        judgeScore: items.judgeScore,
        status: items.status,
      })
      .from(items)
      .where(eq(items.evalRunId, id));
    const results: Result[] = [...previous];
    const done = new Set(previous.map((row) => row.caseId));
    for (const item of run.cases) {
      if (done.has(item.id)) continue;
      const start = Date.now();
      const row: typeof items.$inferInsert = {
        evalRunId: id,
        caseId: item.id,
        caseName: item.name,
        prompt: item.prompt,
        status: "failed",
      };
      try {
        const { middleware } = await meteringMiddleware(
          meter,
          { ...actor, apiKeyId },
          run.agentSlug,
          undefined,
          { evalRunId: id, caseId: item.id },
          adapter,
        );
        if (!middleware) throw new Error("Quota denied");
        // One isolated model request: no Agent Run, persistence, tools, delegation or memory.
        const { text: output, chunks } = await chat({
          adapter,
          stream: false,
          debug: false,
          threadId: crypto.randomUUID(),
          systemPrompts: systemPrompt ? [systemPrompt] : [],
          messages: [{ role: "user", content: item.prompt }],
          middleware: [middleware],
        });
        if (!output.trim() || chunks.some((chunk) => chunk.type === "RUN_ERROR"))
          throw new Error("Empty answer");
        row.actualOutput = redactChatText(output).slice(0, 8192);
        row.rulePassed =
          (item.expectedKeywords ?? []).every((word) => output.includes(word)) &&
          !(item.forbiddenKeywords ?? []).some((word) => output.includes(word));
        row.ruleScore = Number(row.rulePassed);
        if (evaluator && needsJudge(item)) {
          const result = await judge(
            evaluator,
            {
              prompt: item.prompt,
              answer: row.actualOutput,
              tools: [],
              referenceAnswer: item.referenceAnswer,
            },
            { userId, deptId: run.deptId, apiKeyId, agentId: run.agentSlug },
            meter,
            { evalRunId: id, caseId: item.id },
            evalPolicy?.judge,
          );
          if (!result) throw new Error("Judge quota denied");
          row.judgeScore = result.relevance;
        }
        row.status = "completed";
      } catch {
        // Provider errors may echo input or credentials. Only expose a bounded failure category.
        row.errorMessage = row.actualOutput ? "judge" : "inference";
        logger.warn(
          {
            scope: "agent:evaluation",
            runId: id,
            caseIndex: results.length,
            category: row.errorMessage,
          },
          "Evaluation case failed",
        );
      }
      row.latencyMs = Date.now() - start;
      await db.transaction(async (tx) => {
        const [saved] = await tx.insert(items).values(row).returning({
          ruleScore: items.ruleScore,
          judgeScore: items.judgeScore,
          status: items.status,
        });
        results.push(saved!);
        await tx.update(runs).set(progress(results, passThreshold)).where(eq(runs.id, id));
      });
    }
    const failed = results.some((row) => row.status === "failed");
    await db
      .update(runs)
      .set({
        status: failed ? "failed" : "completed",
        errorMessage: failed ? "cases" : null,
        finishedAt: new Date(),
      })
      .where(eq(runs.id, id));
  }
  return {
    async enqueue(task: Task) {
      try {
        await queue.getQueue().add("regression", task, { jobId: task.id });
      } catch (error) {
        logger.error(
          { scope: "agent:evaluation", runId: task.id, category: "queue" },
          "Failed to enqueue evaluation",
        );
        // A lost acknowledgement can race a Worker that has already claimed the batch.
        await db
          .update(runs)
          .set({ status: "failed", errorMessage: "queue", finishedAt: new Date() })
          .where(and(eq(runs.id, task.id), eq(runs.status, "queued")));
        throw error;
      }
    },
    startWorker() {
      worker ??= wrapManagedWorker(
        new Worker<Task>(
          queueName,
          async (job) => {
            try {
              await execute(job.data);
            } catch {
              logger.error(
                { scope: "agent:evaluation", runId: job.data.id, category: "execution" },
                "Evaluation run failed",
              );
              await fail(job.data.id, "execution");
            }
          },
          { prefix: queue.prefix, connection: createBullMQConnectionOptions(redis) },
        ),
        { queueName, logTag: "agent:evaluation" },
      );
      return worker;
    },
    async close() {
      await worker?.close();
      await queue.close();
    },
  };
}
