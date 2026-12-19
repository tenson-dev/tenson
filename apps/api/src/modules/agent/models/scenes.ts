import { schema, type Database, type DatabaseTransaction } from "@workspace/db";
import { eq, inArray, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import { supportsAssignmentEffort } from "./reasoning";
import type { AgentModelScenes } from "./schema";
import { transcriptionProtocol } from "./transcription";

const {
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
type Assignment = typeof assignments.$inferSelect;
const modelTypes = {
  chat: "chat",
  memory: "chat",
  memoryEmbedding: "embedding",
  evaluation: "chat",
  attachmentTranscription: "asr",
} satisfies Record<Assignment["slot"], (typeof models.$inferSelect)["type"]>;

// The runtime speaks OpenAI-compatible protocols. Native Messages and
// multimodal Ark embeddings use different wire formats in the test panel.
export function supportsScene(provider: string, type: string, name: string) {
  if (type === "asr") return transcriptionProtocol(provider, name) !== undefined;
  return (
    (type === "chat" && provider !== "anthropic") || (type === "embedding" && provider !== "ark")
  );
}

export function readScenes(rows: Assignment[]): AgentModelScenes | null {
  if (!rows.length) return null;
  const slots = new Map(rows.map((row) => [row.slot, row]));
  function language(slot: "chat" | "memory" | "evaluation") {
    const { modelId, api, reasoningEffort } = slots.get(slot)!;
    return { modelId, api: api!, reasoningEffort };
  }
  return {
    chat: language("chat"),
    memory: { ...language("memory"), embeddingModelId: slots.get("memoryEmbedding")!.modelId },
    evaluation: {
      ...language("evaluation"),
      samplePercent: slots.get("evaluation")!.samplePercent!,
    },
    attachmentTranscriptionModelId: slots.get("attachmentTranscription")?.modelId ?? null,
  };
}

export async function assertModelChangeAllowed(
  tx: DatabaseTransaction,
  id: string,
  replacement?: { provider: string; name: string },
) {
  const current = await tx.select().from(assignments).where(eq(assignments.modelId, id));
  for (const assignment of current) {
    if (!replacement) throw DomainError.conflict("errors.agentModelInUse");
    // Rebinding keeps the model's database ID and every existing assignment.
    if (!supportsAssignmentEffort(replacement.provider, replacement.name, assignment)) {
      throw DomainError.conflict("errors.agentModelEffortInUse");
    }
  }
}

export async function saveScenes(db: Database, scenes: AgentModelScenes) {
  const { embeddingModelId, ...memory } = scenes.memory;
  const selected: Assignment[] = [
    { slot: "chat", ...scenes.chat, samplePercent: null },
    { slot: "memory", ...memory, samplePercent: null },
    {
      slot: "memoryEmbedding",
      modelId: embeddingModelId,
      api: null,
      reasoningEffort: null,
      samplePercent: null,
    },
    { slot: "evaluation", ...scenes.evaluation },
  ];
  if (scenes.attachmentTranscriptionModelId !== null) {
    selected.push({
      slot: "attachmentTranscription",
      modelId: scenes.attachmentTranscriptionModelId,
      api: null,
      reasoningEffort: null,
      samplePercent: null,
    });
  }
  const before = await db.transaction(async (tx) => {
    // Model edits and deletions take the same lock. Hold it until all
    // choices are committed so a concurrent disable cannot invalidate a selection.
    const candidates = await tx
      .select({ model: models, provider: connections.provider })
      .from(models)
      .innerJoin(connections, eq(models.connectionId, connections.id))
      .where(
        inArray(
          models.id,
          selected.map((row) => row.modelId),
        ),
      )
      .orderBy(models.id)
      .for("update", { of: models });
    for (const selection of selected) {
      const { slot, modelId } = selection;
      const item = candidates.find(({ model }) => model.id === modelId);
      const type = modelTypes[slot];
      if (
        !item?.model.enabled ||
        item.model.type !== type ||
        !supportsScene(item.provider, type, item.model.name)
      ) {
        throw DomainError.badRequest("errors.agentModelSceneInvalid");
      }
      if (!supportsAssignmentEffort(item.provider, item.model.name, selection)) {
        throw DomainError.badRequest("errors.agentModelEffortUnsupported");
      }
    }
    const prior = await tx.select().from(assignments).orderBy(assignments.slot).for("update");
    await tx
      .insert(assignments)
      .values(selected)
      .onConflictDoUpdate({
        target: assignments.slot,
        set: {
          modelId: sql`excluded.model_id`,
          api: sql`excluded.api`,
          reasoningEffort: sql`excluded.reasoning_effort`,
          samplePercent: sql`excluded.sample_percent`,
        },
      });
    if (scenes.attachmentTranscriptionModelId === null) {
      await tx.delete(assignments).where(eq(assignments.slot, "attachmentTranscription"));
    }
    return readScenes(prior);
  });
  recordAuditDiff({ before, after: scenes, meta: { operation: "scenes" } });
  return scenes;
}
