import { schema, withDataScope, type Database } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, desc, eq, lt, ne, or, sql } from "drizzle-orm";

import { timestampRange } from "../../../lib/http/timestamp";
import type { LowQuery, QualityFilters } from "./schema";

const { agentEvaluations: e, sysUsers: users, sysDepartments: departments } = schema;

// Keep date-only requests on the same local calendar as the trend and the Admin picker.
function scope(actor: AuthzSnapshot, input: QualityFilters, timezone: string) {
  const { startAt, endAt, endBefore, agentId, modelId } = input;
  return withDataScope(
    { deptId: e.deptId, createdBy: e.userId },
    actor,
    agentId ? eq(e.agentId, agentId) : undefined,
    modelId ? eq(e.modelId, modelId) : undefined,
    startAt?.length === 10
      ? sql`${e.createdAt} >= (${startAt}::date::timestamp at time zone ${timezone})`
      : undefined,
    endAt?.length === 10
      ? sql`${e.createdAt} < ((${endAt}::date + 1)::timestamp at time zone ${timezone})`
      : undefined,
    timestampRange(e.createdAt, {
      startAt: startAt?.length === 10 ? undefined : startAt,
      endAt: endAt?.length === 10 ? undefined : endAt,
      endBefore,
    }),
  );
}
const metrics = {
  approvalRate: sql<number | null>`avg(${e.score}) filter (where ${e.source}='feedback')`,
  rulePassRate: sql<number | null>`avg(${e.passed}::int) filter (where ${e.source}='rule')::float8`,
  avgJudgeScore: sql<number | null>`avg(${e.score}) filter (where ${e.source}='judge')`,
};
const group = { ...metrics, totalCount: sql<number>`count(*)::int` };

export async function getOverview(
  db: Database,
  actor: AuthzSnapshot,
  input: QualityFilters,
  timezone: string,
) {
  const where = scope(actor, input, timezone);
  const date = sql<string>`to_char(${e.createdAt} at time zone ${timezone}, 'YYYY-MM-DD')`.as(
    "day",
  );
  const [[summary], trend, byAgent, byVersion, byModel] = await Promise.all([
    db
      .select({
        ...metrics,
        feedbackCount: sql<number>`count(*) filter (where ${e.source}='feedback')::int`,
        ruleCount: sql<number>`count(*) filter (where ${e.source}='rule')::int`,
        judgeCount: sql<number>`count(*) filter (where ${e.source}='judge')::int`,
      })
      .from(e)
      .where(where),
    db
      .select({ date, ...group })
      .from(e)
      .where(where)
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db
      .select({ agentId: e.agentId, ...group })
      .from(e)
      .where(where)
      .groupBy(e.agentId)
      .orderBy(e.agentId),
    db
      .select({ agentId: e.agentId, definitionVersionNumber: e.definitionVersionNumber, ...group })
      .from(e)
      .where(where)
      .groupBy(e.agentId, e.definitionVersionNumber)
      .orderBy(e.agentId, desc(e.definitionVersionNumber)),
    db
      .select({ modelId: e.modelId, modelName: sql<string | null>`max(${e.modelName})`, ...group })
      .from(e)
      .where(where)
      .groupBy(e.modelId)
      .orderBy(e.modelId),
  ]);
  return { summary: summary!, trend, byAgent, byVersion, byModel };
}

export async function listLowScores(
  db: Database,
  actor: AuthzSnapshot,
  input: LowQuery,
  timezone: string,
) {
  const { page, pageSize, source, maxScore } = input;
  const where = and(
    scope(actor, input, timezone),
    source ? eq(e.source, source) : undefined,
    or(
      and(eq(e.source, "feedback"), eq(e.score, 0)),
      and(ne(e.source, "feedback"), lt(e.score, maxScore)),
    ),
  );
  const [total, rows] = await Promise.all([
    db.$count(e, where),
    db
      .select({
        id: e.id,
        runId: e.runId,
        agentId: e.agentId,
        definitionVersionNumber: e.definitionVersionNumber,
        modelId: e.modelId,
        modelName: e.modelName,
        source: e.source,
        name: e.name,
        score: e.score,
        tags: e.tags,
        comment: e.comment,
        createdAt: e.createdAt,
        userName: users.name,
        deptName: departments.name,
      })
      .from(e)
      .leftJoin(users, eq(e.userId, users.id))
      .leftJoin(departments, eq(e.deptId, departments.id))
      .where(where)
      .orderBy(desc(e.createdAt), desc(e.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return {
    total,
    page,
    pageSize,
    items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
  };
}
