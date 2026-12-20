import { schema, type Database, type DatabaseTransaction } from "@tenson/db";
import { allowSessionModelOverrideSetting } from "@tenson/shared/settings";
import { arrayContains, eq, inArray, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import { resolveStrictSetting, type SettingsReader } from "../../settings/reader";
import { assignmentEfforts, supportsAssignmentEffort } from "./reasoning";
import type { AgentCapabilities, AgentModelScenes, AgentSceneSettings } from "./schema";
import { transcriptionProtocol } from "./transcription";

const {
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
type Assignment = typeof assignments.$inferSelect;
const modelTypes = {
  chat: "llm",
  memory: "llm",
  memoryEmbedding: "embedding",
  evaluation: "llm",
  attachmentTranscription: "asr",
} satisfies Record<Assignment["slot"], (typeof models.$inferSelect)["type"]>;

export function supportsScene(
  provider: string,
  type: string,
  name: string,
): type is AgentSceneSettings["models"][number]["type"] {
  if (type === "asr") return transcriptionProtocol(provider, name) !== undefined;
  return type === "llm" || (type === "embedding" && provider !== "ark");
}

export function readScenes(rows: Assignment[]): AgentModelScenes | null {
  if (!rows.length) return null;
  const slots = new Map(rows.map((row) => [row.slot, row]));
  const chatRow = slots.get("chat");
  if (!chatRow) return null;
  function toLanguage(row: Assignment) {
    return {
      modelId: row.modelId,
      api: row.api!,
      reasoningEffort: row.reasoningEffort,
      ...(row.fallbackModelIds.length && { fallbackModelIds: row.fallbackModelIds }),
      ...(row.attemptTimeoutMs && { attemptTimeoutMs: row.attemptTimeoutMs }),
    };
  }
  const memoryRow = slots.get("memory");
  const embeddingRow = slots.get("memoryEmbedding");
  const evaluationRow = slots.get("evaluation");
  return {
    chat: toLanguage(chatRow),
    memory:
      memoryRow && embeddingRow
        ? { ...toLanguage(memoryRow), embeddingModelId: embeddingRow.modelId }
        : null,
    evaluation: evaluationRow
      ? {
          ...toLanguage(evaluationRow),
          samplePercent: evaluationRow.samplePercent!,
        }
      : null,
    attachmentTranscriptionModelId: slots.get("attachmentTranscription")?.modelId ?? null,
  };
}

export async function loadSceneSettings(db: Database): Promise<AgentSceneSettings> {
  // Read the choices and assignments in one snapshot without selecting connection credentials.
  const rows = await db
    .select({
      model: {
        id: models.id,
        name: models.name,
        displayName: models.displayName,
        type: models.type,
        connectionName: connections.name,
        provider: connections.provider,
      },
      assignment: assignments,
    })
    .from(models)
    .innerJoin(connections, eq(connections.id, models.connectionId))
    .leftJoin(assignments, eq(assignments.modelId, models.id))
    .where(eq(models.enabled, true))
    .orderBy(models.displayName, models.name, models.id);

  const candidates = new Map<string, AgentSceneSettings["models"][number]>();
  const reasoningEfforts: AgentSceneSettings["reasoningEfforts"] = {};
  for (const { model } of rows) {
    const { id, provider, type, name } = model;
    if (candidates.has(id) || !supportsScene(provider, type, name)) continue;
    candidates.set(id, { ...model, type });
    if (type === "llm") {
      const efforts = assignmentEfforts(provider, name);
      if (efforts) reasoningEfforts[id] = efforts;
    }
  }
  return {
    scenes: readScenes(rows.flatMap(({ assignment }) => (assignment ? [assignment] : []))),
    models: Array.from(candidates.values()),
    reasoningEfforts,
  };
}

export async function loadAgentCapabilities(
  db: Database,
  settings: SettingsReader,
  config?: AgentModelScenes["chat"] | null,
): Promise<AgentCapabilities> {
  const [allowSessionModelOverride, modelRows, assignmentRows] = await Promise.all([
    resolveStrictSetting(settings, allowSessionModelOverrideSetting),
    db
      .select({
        id: models.id,
        name: models.name,
        displayName: models.displayName,
        type: models.type,
        supportsVision: models.supportsVision,
        provider: connections.provider,
      })
      .from(models)
      .innerJoin(connections, eq(connections.id, models.connectionId))
      .where(eq(models.enabled, true))
      .orderBy(models.displayName, models.name, models.id),
    db
      .select({
        slot: assignments.slot,
        modelId: assignments.modelId,
        api: assignments.api,
        reasoningEffort: assignments.reasoningEffort,
        name: models.name,
        type: models.type,
        provider: connections.provider,
      })
      .from(assignments)
      .innerJoin(models, eq(assignments.modelId, models.id))
      .innerJoin(connections, eq(connections.id, models.connectionId))
      .where(eq(models.enabled, true)),
  ]);

  const bySlot = new Map(assignmentRows.map((row) => [row.slot, row]));
  if (config) {
    const model = modelRows.find((item) => item.id === config.modelId);
    if (model) bySlot.set("chat", { ...model, ...config, slot: "chat" });
    else bySlot.delete("chat");
  }
  const isValidLanguageSlot = (slot: "chat" | "memory") => {
    const row = bySlot.get(slot);
    return (
      !!row &&
      row.type === "llm" &&
      !!row.api &&
      supportsScene(row.provider, "llm", row.name) &&
      supportsAssignmentEffort(row.provider, row.name, row)
    );
  };
  const chatRow = bySlot.get("chat");
  const chatReady = isValidLanguageSlot("chat");
  const embeddingRow = bySlot.get("memoryEmbedding");
  const memoryEnabled =
    isValidLanguageSlot("memory") &&
    !!embeddingRow &&
    embeddingRow.type === "embedding" &&
    supportsScene(embeddingRow.provider, "embedding", embeddingRow.name);
  const speechRow = bySlot.get("attachmentTranscription");
  const transcriptionEnabled =
    !!speechRow &&
    speechRow.type === "asr" &&
    supportsScene(speechRow.provider, "asr", speechRow.name);

  const availableModels: AgentCapabilities["models"] = [];
  for (const row of modelRows) {
    if (row.type !== "llm" || !supportsScene(row.provider, "llm", row.name)) continue;
    const efforts = assignmentEfforts(row.provider, row.name);
    const chatEfforts = efforts
      ? {
          ...(efforts.anthropic && { anthropic: efforts.anthropic }),
          ...(efforts.gemini && { gemini: efforts.gemini }),
          ...(efforts.responses ? { responses: efforts.responses } : {}),
          ...(efforts["chat-completions"]
            ? { "chat-completions": efforts["chat-completions"] }
            : {}),
          ...(efforts.chatCompletionsWithTools
            ? { chatCompletionsWithTools: efforts.chatCompletionsWithTools }
            : {}),
        }
      : undefined;
    availableModels.push({
      id: row.id,
      name: row.name,
      displayName: row.displayName,
      supportsVision: row.supportsVision,
      ...(chatEfforts && Object.keys(chatEfforts).length > 0
        ? { reasoningEfforts: chatEfforts }
        : {}),
    });
  }

  return {
    chatReady,
    allowSessionModelOverride,
    defaultChat:
      chatReady && chatRow
        ? {
            modelId: chatRow.modelId,
            api: chatRow.api!,
            reasoningEffort: chatRow.reasoningEffort,
          }
        : null,
    models: availableModels,
    memoryEnabled,
    transcriptionEnabled,
  };
}

export async function assertModelChangeAllowed(
  tx: DatabaseTransaction,
  id: string,
  replacement?: { provider: string; name: string },
) {
  const bases = schema.agentKnowledgeBases;
  if (!replacement) {
    const [bound] = await tx
      .select({ id: bases.id })
      .from(bases)
      .where(or(eq(bases.embeddingModelId, id), eq(bases.rerankModelId, id)))
      .limit(1);
    if (bound) throw DomainError.conflict("errors.knowledgeModelInUse");
  }
  const current = await tx
    .select()
    .from(assignments)
    .where(or(eq(assignments.modelId, id), arrayContains(assignments.fallbackModelIds, [id])));
  const overrides = await tx
    .select({
      modelId: schema.agentDefinitions.modelId,
      api: schema.agentDefinitions.api,
      reasoningEffort: schema.agentDefinitions.reasoningEffort,
    })
    .from(schema.agentDefinitions)
    .where(
      or(
        eq(schema.agentDefinitions.modelId, id),
        arrayContains(schema.agentDefinitions.fallbackModelIds, [id]),
      ),
    );
  for (const assignment of [
    ...current,
    ...overrides.map((row) => ({ ...row, slot: "chat" as const })),
  ]) {
    if (!replacement) throw DomainError.conflict("errors.agentModelInUse");
    if (assignment.modelId !== id) continue;
    // Rebinding keeps the model's database ID and every existing assignment.
    if (!supportsAssignmentEffort(replacement.provider, replacement.name, assignment)) {
      throw DomainError.conflict("errors.agentModelEffortInUse");
    }
  }
}

export async function saveScenes(db: Database, scenes: AgentModelScenes) {
  const selected: (typeof assignments.$inferInsert)[] = [
    { slot: "chat", ...scenes.chat, samplePercent: null },
  ];
  const removedSlots: Assignment["slot"][] = [];

  if (scenes.memory !== null) {
    const { embeddingModelId, ...memory } = scenes.memory;
    selected.push(
      { slot: "memory", ...memory, samplePercent: null },
      {
        slot: "memoryEmbedding",
        modelId: embeddingModelId,
        api: null,
        reasoningEffort: null,
        samplePercent: null,
      },
    );
  } else {
    removedSlots.push("memory", "memoryEmbedding");
  }

  if (scenes.evaluation !== null) {
    selected.push({ slot: "evaluation", ...scenes.evaluation });
  } else {
    removedSlots.push("evaluation");
  }

  if (scenes.attachmentTranscriptionModelId !== null) {
    selected.push({
      slot: "attachmentTranscription",
      modelId: scenes.attachmentTranscriptionModelId,
      api: null,
      reasoningEffort: null,
      samplePercent: null,
    });
  } else {
    removedSlots.push("attachmentTranscription");
  }

  const before = await db.transaction(async (tx) => {
    await validateAssignments(tx, selected);
    const prior = await tx.select().from(assignments).orderBy(assignments.slot).for("update");
    await tx
      .insert(assignments)
      .values(selected)
      .onConflictDoUpdate({
        target: assignments.slot,
        set: {
          modelId: sql`excluded.model_id`,
          api: sql`excluded.api`,
          fallbackModelIds: sql`excluded.fallback_model_ids`,
          attemptTimeoutMs: sql`excluded.attempt_timeout_ms`,
          reasoningEffort: sql`excluded.reasoning_effort`,
          samplePercent: sql`excluded.sample_percent`,
        },
      });
    if (removedSlots.length > 0) {
      await tx.delete(assignments).where(inArray(assignments.slot, removedSlots));
    }
    return readScenes(prior);
  });
  recordAuditDiff({ before, after: scenes, meta: { operation: "scenes" } });
  return scenes;
}

export async function validateAssignments(
  tx: DatabaseTransaction,
  selected: (typeof assignments.$inferInsert)[],
) {
  // Model edits and deletions take the same lock. Hold it until all
  // choices are committed so a concurrent disable cannot invalidate a selection.
  const candidates = await tx
    .select({ model: models, provider: connections.provider })
    .from(models)
    .innerJoin(connections, eq(models.connectionId, connections.id))
    .where(
      inArray(
        models.id,
        selected.flatMap((row) => [row.modelId, ...(row.fallbackModelIds ?? [])]),
      ),
    )
    .orderBy(models.id)
    .for("update", { of: models });
  const byId = new Map(candidates.map((item) => [item.model.id, item]));
  for (const selection of selected) {
    const { slot, modelId } = selection;
    const item = byId.get(modelId);
    const ids = selection.fallbackModelIds ?? [];
    if (
      new Set([modelId, ...ids]).size !== ids.length + 1 ||
      ids.some((id) => {
        const fallback = byId.get(id)?.model;
        return !fallback?.enabled || fallback.type !== "llm";
      })
    ) {
      throw DomainError.badRequest("errors.agentModelSceneInvalid");
    }
    const type = modelTypes[slot];
    if (
      !item?.model.enabled ||
      item.model.type !== type ||
      !supportsScene(item.provider, type, item.model.name)
    ) {
      throw DomainError.badRequest("errors.agentModelSceneInvalid");
    }
    if (
      !supportsAssignmentEffort(item.provider, item.model.name, {
        slot,
        api: selection.api ?? null,
        reasoningEffort: selection.reasoningEffort ?? null,
      })
    ) {
      throw DomainError.badRequest("errors.agentModelEffortUnsupported");
    }
  }
}
