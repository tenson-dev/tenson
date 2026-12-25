import { schema, type DbSelectable } from "@tenson/db";
import { and, eq } from "drizzle-orm";

const { agentModels: models, agentModelAssignments: assignments } = schema;

export const embeddingSlot = eq(assignments.slot, "knowledgeEmbedding");
const assigned = eq(models.id, assignments.modelId);
const enabled = eq(models.enabled, true);
export const embeddingModel = and(assigned, enabled, eq(models.type, "embedding"));
export const rerankAssignment = and(
  eq(assignments.slot, "knowledgeRerank"),
  assigned,
  enabled,
  eq(models.type, "rerank"),
);

export function activeEmbedding(db: DbSelectable) {
  return db
    .select({ id: models.id })
    .from(models)
    .innerJoin(assignments, and(embeddingSlot, embeddingModel));
}
