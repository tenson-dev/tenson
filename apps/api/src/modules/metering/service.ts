import {
  buildDataScopeFilter,
  type Database,
  type DatabaseTransaction,
  matchesKeyword,
  schema,
  USER_DATA_SCOPE_COLS,
} from "@tenson/db";
import type { MetricCode } from "@tenson/metering";
import { type AuthzSnapshot, DATA_SCOPES } from "@tenson/shared";
import { and, count, desc, eq, gte, inArray, isNull, or, sql, sum } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { verifyTargetUserGovernable } from "../authz/service";
import type { CreateQuota, QuotasQuery, UsageQuery } from "./schema";

const { usageQuotas: q, sysDepartments: d, sysUsers: u, usageDailyRollups: r } = schema;
const fields = {
  id: q.id,
  scopeType: q.scopeType,
  scopeId: q.scopeId,
  metricCode: sql<MetricCode>`${q.metricCode}`,
  period: q.period,
  limit: q.limit,
};

// SELF can govern self-created Users, never a whole Department. Global and Agent
// policies affect multiple Departments and require unrestricted Data Scope.
function departmentScope(actor: AuthzSnapshot) {
  return buildDataScopeFilter(
    { deptId: d.id, createdBy: q.createdBy },
    {
      ...actor,
      dataScopes: actor.dataScopes.filter((rule) => rule.dataScope !== DATA_SCOPES.SELF),
    },
  );
}

function visible(source: Pick<Database, "select">, actor: AuthzSnapshot) {
  const departments = departmentScope(actor);
  // Archiving a User revokes all their API Keys; retire their policy from management too.
  const users = source
    .select({ id: u.id })
    .from(u)
    .where(and(isNull(u.deletedAt), buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor)));
  return or(
    departments
      ? inArray(q.deptId, source.select({ id: d.id }).from(d).where(departments))
      : inArray(q.scopeType, ["global", "dept", "agent"]),
    inArray(q.userId, users),
  );
}

async function checkTarget(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  { scopeType, scopeId }: Pick<CreateQuota, "scopeType" | "scopeId">,
) {
  if (scopeType === "user") {
    await verifyTargetUserGovernable(tx, scopeId, actor, { lock: true });
  } else if (scopeType === "dept") {
    const [target] = await tx
      .select({ id: d.id })
      .from(d)
      .where(and(eq(d.id, Number(scopeId)), departmentScope(actor)))
      .for("share");
    if (!target) throw DomainError.forbidden("errors.departmentOutsideDataScope");
  } else if (departmentScope(actor)) throw DomainError.forbidden("errors.scopeAll");
}

export function createQuotaService(db: Database) {
  return {
    async targets(actor: AuthzSnapshot, scopeType: "dept" | "user", keyword?: string) {
      if (scopeType === "dept")
        return db
          .select({ id: sql<string>`${d.id}::text`, name: d.name })
          .from(d)
          .where(and(departmentScope(actor), matchesKeyword(keyword, d.name)))
          .orderBy(d.name, d.id)
          .limit(50);
      return db
        .select({ id: u.id, name: sql<string>`${u.name} || ' (' || ${u.username} || ')'` })
        .from(u)
        .where(
          and(
            isNull(u.deletedAt),
            buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor),
            matchesKeyword(keyword, u.name, u.username),
          ),
        )
        .orderBy(u.name, u.id)
        .limit(50);
    },
    async list(actor: AuthzSnapshot, { page, pageSize, scopeType, metricCode }: QuotasQuery) {
      const filter = and(
        visible(db, actor),
        scopeType && eq(q.scopeType, scopeType),
        metricCode && eq(q.metricCode, metricCode),
      );
      const [items, [total]] = await Promise.all([
        db
          .select({
            ...fields,
            targetName: sql<
              string | null
            >`coalesce(${d.name},${u.name} || ' (' || ${u.username} || ')')`,
          })
          .from(q)
          .leftJoin(d, eq(q.deptId, d.id))
          .leftJoin(u, eq(q.userId, u.id))
          .where(filter)
          .orderBy(desc(q.id))
          .offset((page - 1) * pageSize)
          .limit(pageSize),
        db.select({ value: count() }).from(q).where(filter),
      ]);
      return { items, total: total!.value, page, pageSize };
    },
    async create(actor: AuthzSnapshot, input: CreateQuota) {
      const after = await db.transaction(async (tx) => {
        await checkTarget(tx, actor, input);
        const [row] = await tx
          .insert(q)
          .values({
            ...input,
            createdBy: actor.userId,
            deptId: input.scopeType === "dept" ? Number(input.scopeId) : null,
            userId: input.scopeType === "user" ? input.scopeId : null,
          })
          .onConflictDoNothing()
          .returning(fields);
        if (!row) throw DomainError.conflict("errors.duplicateQuota");
        return row;
      });
      recordAuditDiff({ after });
      return after;
    },
    async change(actor: AuthzSnapshot, id: number, limit: number | null) {
      const diff = await db.transaction(async (tx) => {
        const where = and(eq(q.id, id), visible(tx, actor));
        const [before] = await tx.select(fields).from(q).where(where).for("update");
        if (!before) throw DomainError.notFound("errors.notFound");
        await checkTarget(tx, actor, before);
        const [row] =
          limit === null
            ? await tx.delete(q).where(where).returning(fields)
            : await tx.update(q).set({ limit }).where(where).returning(fields);
        if (!row) throw DomainError.notFound("errors.notFound");
        return { before, after: limit === null ? null : row };
      });
      recordAuditDiff(diff);
      return diff.after;
    },
    async usage(actor: AuthzSnapshot, { metricCode, days }: UsageQuery) {
      const scope = buildDataScopeFilter({ deptId: r.deptId, createdBy: r.userId }, actor);
      const throughDay = new Date().toISOString().slice(0, 10);
      const daily = db
        .select({
          deptId: r.deptId,
          deptName: d.name,
          day: r.day,
          quantity: sum(r.quantity).as("quantity"),
          estimatedCostMicroUsd: sum(r.estimatedCostMicroUsd).as("estimated_cost_micro_usd"),
          costMicroUsd: sum(r.costMicroUsd).as("cost_micro_usd"),
        })
        .from(r)
        .leftJoin(d, eq(r.deptId, d.id))
        .where(
          and(
            scope,
            metricCode === "estimatedCost"
              ? inArray(r.metricCode, ["ai.tokens", "eval.judge"])
              : eq(r.metricCode, metricCode),
            gte(r.day, sql`${throughDay}::date - ${days - 1}::int`),
            sql`${r.day} <= ${throughDay}::date`,
          ),
        )
        .groupBy(r.deptId, d.name, r.day)
        .as("daily");
      const items = await db
        .select({
          deptId: daily.deptId,
          deptName: daily.deptName,
          daily: sql<
            Record<string, string>
          >`json_object_agg(${daily.day}, ${daily.quantity}::text)`,
          dailyEstimatedCostMicroUsd: sql<
            Record<string, string>
          >`json_object_agg(${daily.day}, ${daily.estimatedCostMicroUsd}::text)`,
          estimatedCostMicroUsd: sum(daily.estimatedCostMicroUsd).mapWith(String),
          quantity: sum(daily.quantity).mapWith(String),
          costMicroUsd: sum(daily.costMicroUsd).mapWith(String),
        })
        .from(daily)
        .groupBy(daily.deptId, daily.deptName)
        .orderBy(
          desc(sum(metricCode === "estimatedCost" ? daily.estimatedCostMicroUsd : daily.quantity)),
          daily.deptId,
        );
      return {
        throughDay,
        items,
        quantity: String(items.reduce((n, item) => n + BigInt(item.quantity), 0n)),
        estimatedCostMicroUsd: String(
          items.reduce((n, item) => n + BigInt(item.estimatedCostMicroUsd), 0n),
        ),
        costMicroUsd: String(items.reduce((n, item) => n + BigInt(item.costMicroUsd), 0n)),
      };
    },
  };
}
