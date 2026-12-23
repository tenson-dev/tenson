import { schema, type DatabaseTransaction } from "@tenson/db";
import { eq, inArray, or } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";

const { agentKnowledgeBases: bases, agentModels: models } = schema;
type Base = typeof bases.$inferSelect;
type Model = typeof models.$inferSelect;

export async function assertKnowledgeModelUnused(tx: DatabaseTransaction, id: string) {
  const [bound] = await tx
    .select({ id: bases.id })
    .from(bases)
    .where(or(eq(bases.embeddingModelId, id), eq(bases.rerankModelId, id)))
    .limit(1);
  if (bound) throw DomainError.conflict("errors.knowledgeModelInUse");
}

export function indexStatusAfterEdit(
  before: Pick<Base, "status" | "embeddingModelId">,
  embeddingModelId: string,
) {
  return before.embeddingModelId === embeddingModelId ? before.status : "needs_reindex";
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
    affected = eq(bases.embeddingModelId, before.id);
  } else {
    if (!change.targetChanged) return;
    affected = inArray(
      bases.embeddingModelId,
      tx.select({ id: models.id }).from(models).where(eq(models.connectionId, change.connectionId)),
    );
  }
  await tx.update(bases).set({ status: "needs_reindex", updatedAt: new Date() }).where(affected);
}
