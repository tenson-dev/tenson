import { schema, type Database } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, inArray } from "drizzle-orm";

import { knowledgeScope } from "../knowledge/access";
import { retrievalSchema, toolCallSchema } from "./schema";

const { agentRunToolCalls: calls, agentRunRetrievals: hits, agentKnowledgeBases: bases } = schema;

export function maskRetrieval(
  row: typeof hits.$inferSelect,
  actor: Pick<AuthzSnapshot, "isSuperAdmin">,
  accessible: ReadonlySet<number>,
) {
  const visible = actor.isSuperAdmin || accessible.has(row.knowledgeBaseId);
  return retrievalSchema.parse({
    ...row,
    excerpt: visible ? row.excerpt : null,
    excerptRedacted: !visible,
  });
}

// The caller must first authorize this Run via Data Scope. Source access is evaluated
// independently at read time, including when a Knowledge Base has since been deleted.
export async function readRunEvidence(db: Database, runIds: string[], actor: AuthzSnapshot) {
  const [tools, rows] = await Promise.all([
    db.select().from(calls).where(inArray(calls.runId, runIds)).orderBy(calls.sequence),
    db.select().from(hits).where(inArray(hits.runId, runIds)).orderBy(hits.sequence),
  ]);
  const ids = [...new Set(rows.map((r) => r.knowledgeBaseId))];
  const allowed =
    actor.isSuperAdmin || !ids.length
      ? []
      : await db
          .select({ id: bases.id })
          .from(bases)
          .where(and(inArray(bases.id, ids), knowledgeScope(actor)));
  const accessible = new Set(allowed.map((r) => r.id));
  const callsByRun = Map.groupBy(tools, (row) => row.runId);
  const hitsByRun = Map.groupBy(rows, (row) => row.runId);
  return (runId: string) => ({
    toolCalls: toolCallSchema.array().parse(callsByRun.get(runId) ?? []),
    retrievals: (hitsByRun.get(runId) ?? []).map((row) => maskRetrieval(row, actor, accessible)),
  });
}
