import { schema } from "@workspace/db";
import type { Quota, Usage } from "@workspace/metering";
import { and, eq, or, sql } from "drizzle-orm";

import type { createMetering } from "./ingest";

export type Metering = ReturnType<typeof createMetering>;

export function quotaFilter({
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
  return and(eq(q.metricCode, metricCode), targets);
}

// Read active policies in the credential recheck statement without another round trip.
export function applicableQuotas(input: Parameters<typeof quotaFilter>[0]) {
  const q = schema.usageQuotas;
  return sql<Quota[]>`(
    SELECT coalesce(json_agg(json_build_object(
      'id', ${q.id}, 'period', ${q.period}, 'limit', ${q.limit}
    )), '[]')
    FROM ${q} WHERE ${quotaFilter(input)}
  )`;
}
