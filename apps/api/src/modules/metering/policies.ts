import { schema } from "@workspace/db";
import type { Quota, Usage } from "@workspace/metering";
import { and, eq, or, sql } from "drizzle-orm";

// Read active policies in the credential recheck statement. No extra DB round trip or
// stale policy cache; only the trusted caller supplies the dimensions, never HTTP input.
export function applicableQuotas({
  userId,
  deptId,
  agentId,
  metricCode,
}: Pick<Usage, "userId" | "deptId" | "agentId" | "metricCode">) {
  const q = schema.usageQuotas;
  const targets = or(
    and(eq(q.scopeType, "global"), eq(q.scopeId, "*")),
    and(eq(q.scopeType, "user"), eq(q.scopeId, userId)),
    deptId === null ? undefined : and(eq(q.scopeType, "dept"), eq(q.scopeId, String(deptId))),
    agentId ? and(eq(q.scopeType, "agent"), eq(q.scopeId, agentId)) : undefined,
  );
  return sql<Quota[]>`(
    SELECT coalesce(json_agg(json_build_object(
      'id', ${q.id}, 'period', ${q.period}, 'limit', ${q.limit}
    )), '[]')
    FROM ${q} WHERE ${and(eq(q.metricCode, metricCode), targets)}
  )`;
}
