import { schema, type DatabaseTransaction } from "@tenson/db";
import { and, eq, exists, isNotNull, type SQL } from "drizzle-orm";

const {
  agentKnowledgeBases: bases,
  agentModelAssignments: assignments,
  agentModels: models,
} = schema;
type Model = typeof models.$inferSelect;

export function markKnowledgeBasesForReindex(tx: DatabaseTransaction, condition?: SQL) {
  return tx
    .update(bases)
    .set({ status: "needs_reindex", updatedAt: new Date() })
    .where(and(isNotNull(bases.embeddingFingerprint), condition));
}

type EmbeddingChange =
  | {
      kind: "model";
      before: Pick<Model, "id" | "type" | "name" | "connectionId">;
      name: string;
      connectionId: string;
    }
  | { kind: "connection"; connectionId: string; targetChanged: boolean };

// Only the embedding space determines whether existing chunks are reusable.
// Access versions also change on credential rotation, which leaves that space intact.
export async function invalidateEmbeddingIndexes(tx: DatabaseTransaction, change: EmbeddingChange) {
  let affected;
  if (change.kind === "model") {
    const { before, name, connectionId } = change;
    if (
      before.type !== "embedding" ||
      (before.name === name && before.connectionId === connectionId)
    )
      return;
    affected = eq(assignments.modelId, before.id);
  } else {
    if (!change.targetChanged) return;
    affected = eq(models.connectionId, change.connectionId);
  }
  const assigned = tx
    .select({ id: assignments.modelId })
    .from(assignments)
    .innerJoin(models, eq(models.id, assignments.modelId))
    .where(and(eq(assignments.slot, "knowledgeEmbedding"), affected));
  await markKnowledgeBasesForReindex(tx, exists(assigned));
}
