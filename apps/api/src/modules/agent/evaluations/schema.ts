import { z } from "@hono/zod-openapi";
import { evaluationCase } from "@tenson/shared";

import { paginationQueryFields } from "../../../lib/http/list-query";
import { agentSlug } from "../definitions/access";
import { listAgentRunsQuerySchema } from "../runs/schema";

const identifier = z.string().trim().min(1).max(128);
const source = z.enum(["feedback", "rule", "judge"]);
export const filters = listAgentRunsQuerySchema
  .pick({ startAt: true, endAt: true, endBefore: true })
  .extend({ agentId: identifier.optional(), modelId: identifier.optional() });
export const lowQuery = filters.extend({
  ...paginationQueryFields(),
  source: source.optional(),
  maxScore: z.coerce.number().min(0).max(1).default(0.6),
});
const score = z.number().nullable();
const metrics = z.object({ approvalRate: score, rulePassRate: score, avgJudgeScore: score });
const definitionVersionNumber = z.int().nullable();
const group = metrics.extend({ totalCount: z.int() });
export const overview = z
  .object({
    summary: metrics.extend({ feedbackCount: z.int(), ruleCount: z.int(), judgeCount: z.int() }),
    trend: z.array(group.extend({ date: z.iso.date() })),
    byAgent: z.array(group.extend({ agentId: z.string() })),
    byVersion: z.array(group.extend({ agentId: z.string(), definitionVersionNumber })),
    byModel: z.array(
      group.extend({ modelId: z.string().nullable(), modelName: z.string().nullable() }),
    ),
  })
  .openapi("EvaluationOverview");
export const lowScores = z.object({
  page: z.int(),
  pageSize: z.int(),
  total: z.int(),
  items: z.array(
    z
      .object({
        id: z.uuid(),
        runId: z.string(),
        agentId: z.string(),
        definitionVersionNumber,
        modelId: z.string().nullable(),
        modelName: z.string().nullable(),
        source,
        name: z.string(),
        score: z.number(),
        tags: z.array(z.string()),
        comment: z.string().nullable(),
        createdAt: z.iso.datetime(),
        userName: z.string().nullable(),
        deptName: z.string().nullable(),
      })
      .openapi("LowScore"),
  ),
});
export const datasetParams = z.object({ id: z.uuid() });
export const datasetBody = z
  .object({
    name: identifier,
    description: z.string().trim().max(1024).default(""),
    agentSlug: agentSlug.nullable().default(null),
    cases: z
      .array(evaluationCase)
      .min(1)
      .max(100)
      .refine((items) => new Set(items.map((i) => i.id)).size === items.length),
  })
  .strict();
export const dataset = datasetBody
  .extend({ id: z.uuid(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime() })
  .openapi("EvaluationDataset");
export const datasetList = z
  .object({
    items: z.array(dataset),
    agents: z.array(
      z.object({
        slug: agentSlug,
        name: z.string(),
        versionNumbers: z.array(z.int()),
        hasDraft: z.boolean(),
        publishedVersionNumber: definitionVersionNumber,
      }),
    ),
    models: z.array(z.object({ id: z.string(), displayName: z.string() })),
  })
  .openapi("EvaluationDatasets");
const target = z.strictObject({ agentSlug, modelId: identifier.nullish() });
export const runBody = z.union([
  target.extend({
    target: z.literal("published").optional(),
    versionNumber: z.int32().positive().optional(),
  }),
  target.extend({ target: z.literal("draft") }),
]);
export const runParams = z.object({ runId: z.uuid() });
export const compareQuery = z.object({ baseRunId: z.uuid(), targetRunId: z.uuid() });
export const run = z
  .object({
    id: z.uuid(),
    datasetId: z.uuid(),
    agentSlug,
    definitionVersionNumber,
    isDraft: z.boolean(),
    baseVersionNumber: definitionVersionNumber,
    modelId: z.string().nullable(),
    modelName: z.string().nullable(),
    status: z.enum(["queued", "running", "completed", "failed"]),
    totalCases: z.int(),
    completedCases: z.int(),
    passedCases: z.int(),
    passRate: score,
    avgRuleScore: score,
    avgJudgeScore: score,
    errorMessage: z.string().nullable(),
    createdAt: z.iso.datetime(),
    startedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .openapi("EvaluationRun");
const item = z
  .object({
    id: z.uuid(),
    caseId: z.string(),
    caseName: z.string(),
    prompt: z.string(),
    actualOutput: z.string().nullable(),
    rulePassed: z.boolean().nullable(),
    ruleScore: score,
    judgeScore: score,
    judgeReason: z.string().nullable(),
    latencyMs: z.int().nullable(),
    status: z.enum(["completed", "failed"]),
    errorMessage: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("EvaluationRunItem");
export const detail = run.extend({ items: z.array(item) }).openapi("EvaluationRunDetail");
export const comparison = z
  .object({
    base: run,
    target: run,
    deltas: z.object({ passRate: score, avgRuleScore: score, avgJudgeScore: score }),
    items: z.array(
      z.object({
        caseId: z.string(),
        base: z.union([item, z.null()]),
        target: z.union([item, z.null()]),
        ruleDelta: score,
        judgeDelta: score,
      }),
    ),
  })
  .openapi("EvaluationComparison");

export type QualityFilters = z.output<typeof filters>;
export type LowQuery = z.output<typeof lowQuery>;
export type DatasetBody = z.output<typeof datasetBody>;
export type RunBody = z.output<typeof runBody>;
