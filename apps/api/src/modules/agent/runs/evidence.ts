import { schema, type Database } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, eq, inArray } from "drizzle-orm";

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
export async function readRunEvidence(db: Database, runId: string, actor: AuthzSnapshot) {
  const [tools, rows] = await Promise.all([
    db.select().from(calls).where(eq(calls.runId, runId)).orderBy(calls.sequence),
    db.select().from(hits).where(eq(hits.runId, runId)).orderBy(hits.sequence),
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
  return {
    toolCalls: toolCallSchema.array().parse(tools),
    retrievals: rows.map((row) => maskRetrieval(row, actor, accessible)),
  };
}
