import { schema, withDataScope } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, desc, eq, exists, isNotNull, isNull, or, sql } from "drizzle-orm";

import { DomainError, extractPgConstraintName } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../../middlewares/audit";
import { registeredFor, visibleTo } from "../definitions/access";
import type { DatasetBody, RunBody } from "./schema";
import { enabledLanguageModel, freezeTarget } from "./target";

const {
  agentEvalDatasets: datasets,
  agentEvalRuns: runs,
  agentEvalRunItems: items,
  agentDefinitions: agents,
  agentModels: models,
  agentDefinitionVersions: versions,
} = schema;
type Dataset = typeof datasets.$inferSelect;
const missing = () => DomainError.notFound("errors.notFound");
function datasetDto({ id, name, description, agentSlug, cases, createdAt, updatedAt }: Dataset) {
  return {
    id,
    name,
    description,
    agentSlug,
    cases,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}
function audit({ id, name, agentSlug, cases, updatedAt }: Dataset) {
  return { id, name, agentSlug, caseCount: cases.length, updatedAt: updatedAt.toISOString() };
}
const runFields = {
  id: runs.id,
  datasetId: runs.datasetId,
  agentSlug: runs.agentSlug,
  definitionVersionNumber: runs.definitionVersionNumber,
  isDraft: runs.isDraft,
  baseVersionNumber: runs.baseVersionNumber,
  modelId: runs.modelId,
  modelName: runs.modelName,
  status: runs.status,
  totalCases: runs.totalCases,
  completedCases: runs.completedCases,
  passedCases: runs.passedCases,
  avgRuleScore: runs.avgRuleScore,
  avgJudgeScore: runs.avgJudgeScore,
  errorMessage: runs.errorMessage,
  createdAt: runs.createdAt,
  startedAt: runs.startedAt,
  finishedAt: runs.finishedAt,
};
function runDto(row: Pick<typeof runs.$inferSelect, keyof typeof runFields>) {
  return {
    ...row,
    passRate: row.completedCases ? row.passedCases / row.totalCases : null,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
function delta(base?: number | null, target?: number | null) {
  return base == null || target == null ? null : target - base;
}
function active(actor: AuthzSnapshot, id?: string) {
  return withDataScope(
    datasets,
    actor,
    isNull(datasets.deletedAt),
    id ? eq(datasets.id, id) : undefined,
  );
}

export function createDatasetService({ db, datasetRuns }: Pick<ApiRuntime, "db" | "datasetRuns">) {
  function visibleDataset(actor: AuthzSnapshot, id?: string) {
    return and(
      active(actor, id),
      or(
        isNull(datasets.agentSlug),
        exists(
          db
            .select({ slug: agents.slug })
            .from(agents)
            .where(and(eq(agents.slug, datasets.agentSlug), registeredFor(actor))),
        ),
      ),
    );
  }
  function visibleRuns(actor: AuthzSnapshot) {
    return db
      .select(runFields)
      .from(runs)
      .innerJoin(
        agents,
        and(
          eq(agents.slug, runs.agentSlug),
          or(visibleTo(actor), and(eq(runs.isDraft, true), registeredFor(actor))),
        ),
      );
  }
  async function get(actor: AuthzSnapshot, id: string) {
    const [dataset] = await db.select().from(datasets).where(visibleDataset(actor, id));
    if (!dataset) throw missing();
    return dataset;
  }
  async function write(actor: AuthzSnapshot, input: DatasetBody, id?: string) {
    if (
      input.agentSlug &&
      !(await db.$count(agents, and(eq(agents.slug, input.agentSlug), registeredFor(actor))))
    )
      throw missing();
    try {
      const { before, after } = await db.transaction(async (tx) => {
        if (!id) {
          const [created] = await tx
            .insert(datasets)
            .values({ ...input, createdBy: actor.userId, deptId: actor.deptId })
            .returning();
          return { after: created! };
        }
        const [before] = await tx.select().from(datasets).where(active(actor, id)).for("update");
        if (!before) throw missing();
        const [updated] = await tx
          .update(datasets)
          .set({ ...input, updatedAt: new Date() })
          .where(eq(datasets.id, id))
          .returning();
        return { before, after: updated! };
      });
      recordAuditDiff({ before: before && audit(before), after: audit(after) });
      return datasetDto(after);
    } catch (error) {
      if (extractPgConstraintName(error) === "agent_eval_datasets_name_idx")
        throw DomainError.conflict("errors.conflict");
      throw error;
    }
  }
  async function detail(actor: AuthzSnapshot, id: string) {
    const [row] = await visibleRuns(actor)
      .innerJoin(datasets, eq(runs.datasetId, datasets.id))
      .where(and(visibleDataset(actor), withDataScope(runs, actor, eq(runs.id, id))));
    if (!row) throw missing();
    const records = await db
      .select({
        id: items.id,
        caseId: items.caseId,
        caseName: items.caseName,
        prompt: items.prompt,
        actualOutput: items.actualOutput,
        rulePassed: items.rulePassed,
        ruleScore: items.ruleScore,
        judgeScore: items.judgeScore,
        judgeReason: items.judgeReason,
        latencyMs: items.latencyMs,
        status: items.status,
        errorMessage: items.errorMessage,
        createdAt: items.createdAt,
      })
      .from(items)
      .where(eq(items.evalRunId, id))
      .orderBy(items.createdAt, items.id);
    return {
      ...runDto(row),
      items: records.map(({ createdAt, ...item }) => ({
        ...item,
        createdAt: createdAt.toISOString(),
      })),
    };
  }
  return {
    write,
    detail,
    async list(actor: AuthzSnapshot) {
      const [rows, available, choices] = await Promise.all([
        db.select().from(datasets).where(visibleDataset(actor)).orderBy(desc(datasets.updatedAt)),
        db
          .select({
            slug: agents.slug,
            name: agents.name,
            hasDraft: sql<boolean>`${agents.draft} is not null`,
            publishedVersionNumber: sql<
              number | null
            >`max(${versions.versionNumber}) filter (where ${versions.id} = ${agents.publishedVersionId})`,
            versionNumbers: sql<
              number[]
            >`coalesce(array_agg(${versions.versionNumber} order by ${versions.versionNumber} desc)
              filter (where ${versions.id} is not null and ${agents.status} = 'active'), '{}')`,
          })
          .from(agents)
          .leftJoin(versions, eq(versions.definitionId, agents.id))
          .where(or(visibleTo(actor), and(registeredFor(actor), isNotNull(agents.draft))))
          .groupBy(agents.id)
          .orderBy(agents.name),
        db
          .select({ id: models.id, displayName: models.displayName })
          .from(models)
          .where(enabledLanguageModel)
          .orderBy(models.displayName),
      ]);
      return { items: rows.map(datasetDto), agents: available, models: choices };
    },
    async remove(actor: AuthzSnapshot, id: string) {
      const [row] = await db
        .update(datasets)
        .set({ deletedAt: new Date() })
        .where(visibleDataset(actor, id))
        .returning();
      if (!row) throw missing();
      recordAuditDiff({ before: audit(row) });
      return { deleted: true as const };
    },
    async history(actor: AuthzSnapshot, id: string) {
      await get(actor, id);
      return (
        await visibleRuns(actor)
          .where(withDataScope(runs, actor, eq(runs.datasetId, id)))
          .orderBy(desc(runs.createdAt))
      ).map(runDto);
    },
    async trigger(actor: AuthzSnapshot, datasetId: string, input: RunBody, apiKeyId?: string) {
      if (!datasetRuns) throw DomainError.conflict("errors.conflict");
      const { cases } = await get(actor, datasetId);
      const [row] = await db.transaction(async (tx) => {
        const frozen = await freezeTarget(tx, actor, input);
        return tx
          .insert(runs)
          .values({
            ...frozen,
            agentSlug: input.agentSlug,
            modelId: input.modelId,
            datasetId,
            cases,
            totalCases: cases.length,
            createdBy: actor.userId,
            deptId: actor.deptId,
          })
          .returning(runFields);
      });
      const result = runDto(row!);
      await recordCommittedAuditDiff({ after: result }, 202);
      await datasetRuns.enqueue({ id: result.id, apiKeyId });
      return result;
    },
    async compare(actor: AuthzSnapshot, baseRunId: string, targetRunId: string) {
      const [{ items: left, ...base }, { items: right, ...target }] = await Promise.all([
        detail(actor, baseRunId),
        detail(actor, targetRunId),
      ]);
      if (
        base.id === target.id ||
        base.datasetId !== target.datasetId ||
        !base.finishedAt ||
        !target.finishedAt
      )
        throw DomainError.badRequest("errors.invalidInput");
      const a = new Map(left.map((item) => [item.caseId, item]));
      const b = new Map(right.map((item) => [item.caseId, item]));
      return {
        base,
        target,
        deltas: {
          passRate: delta(base.passRate, target.passRate),
          avgRuleScore: delta(base.avgRuleScore, target.avgRuleScore),
          avgJudgeScore: delta(base.avgJudgeScore, target.avgJudgeScore),
        },
        items: Array.from(new Set([...a.keys(), ...b.keys()]), (caseId) => {
          const before = a.get(caseId),
            after = b.get(caseId);
          return {
            caseId,
            base: before ?? null,
            target: after ?? null,
            ruleDelta: delta(before?.ruleScore, after?.ruleScore),
            judgeDelta: delta(before?.judgeScore, after?.judgeScore),
          };
        }),
      };
    },
  };
}
