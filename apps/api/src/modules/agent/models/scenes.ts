import { schema, type Database, type DbSelectable, type DatabaseTransaction } from "@tenson/db";
import { type AgentModelApi, resolveModelProtocol } from "@tenson/shared";
import { allowSessionModelOverrideSetting, chatEnabledSetting } from "@tenson/shared/settings";
import { and, isNull, arrayContains, eq, inArray, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import { resolveStrictSettings, type SettingsReader } from "../../settings/reader";
import { markKnowledgeBasesForReindex } from "../knowledge/indexing/index-state";
import { AGENT_MEDIA_DEFAULTS } from "../policy/settings";
import { connectionBase, type ModelAccess } from "./connection";
import {
  assignmentEfforts,
  automaticCandidate,
  effortOptions,
  sessionModelApi,
  supportsAssignmentEffort,
} from "./reasoning";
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
  knowledgeEmbedding: "embedding",
  knowledgeRerank: "rerank",
  evaluation: "llm",
  attachmentTranscription: "asr",
} satisfies Record<Assignment["slot"], (typeof models.$inferSelect)["type"]>;

export function supportsScene(
  provider: string,
  type: string,
  name: string,
): type is AgentSceneSettings["models"][number]["type"] {
  if (type === "asr") return transcriptionProtocol(provider, name) !== undefined;
  return type === "llm" || type === "rerank" || (type === "embedding" && provider !== "ark");
}

export function readScenes(rows: Assignment[]): AgentModelScenes | null {
  if (!rows.length) return null;
  const slots = new Map(rows.map((row) => [row.slot, row]));
  const chatRow = slots.get("chat");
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
  const knowledgeEmbedding = slots.get("knowledgeEmbedding");
  const evaluationRow = slots.get("evaluation");
  return {
    chat: chatRow ? toLanguage(chatRow) : null,
    memory:
      memoryRow && embeddingRow
        ? { ...toLanguage(memoryRow), embeddingModelId: embeddingRow.modelId }
        : null,
    knowledge: knowledgeEmbedding
      ? {
          embeddingModelId: knowledgeEmbedding.modelId,
          rerankModelId: slots.get("knowledgeRerank")?.modelId ?? null,
        }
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
        api: models.api,
        reasoningEfforts: models.reasoningEfforts,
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
    const { id, provider, type, api, name, reasoningEfforts: customEfforts, ...rest } = model;
    if (candidates.has(id) || !supportsScene(provider, type, name)) continue;
    candidates.set(id, {
      id,
      provider,
      type,
      api: type === "llm" ? resolveModelProtocol(provider, api) : null,
      name,
      ...rest,
    });
    if (type === "llm") {
      const efforts = assignmentEfforts(provider, name, customEfforts);
      if (efforts) reasoningEfforts[id] = efforts;
    }
  }
  return {
    scenes: readScenes(rows.flatMap(({ assignment }) => (assignment ? [assignment] : []))),
    models: Array.from(candidates.values()),
    reasoningEfforts,
  };
}

type MemoryModel = {
  modelId: string;
  name: string;
  type: string;
  api?: AgentModelApi | null;
  reasoningEfforts?: string[] | null;
  connection: typeof connections.$inferSelect;
};
type MemorySlot = MemoryModel & {
  assignment: Pick<Assignment, "api" | "reasoningEffort" | "slot" | "fallbackModelIds">;
};

export function validateMemorySlots(
  access: ModelAccess,
  memory: MemorySlot | undefined,
  embedding: MemorySlot | undefined,
  catalog: readonly MemoryModel[],
) {
  if (
    !memory ||
    !embedding ||
    memory.type !== "llm" ||
    !memory.assignment.api ||
    !supportsScene(memory.connection.provider, memory.type, memory.name) ||
    !supportsAssignmentEffort(
      memory.connection.provider,
      memory.name,
      memory.assignment,
      memory.reasoningEfforts,
    ) ||
    embedding.type !== "embedding" ||
    embedding.assignment.api !== null ||
    embedding.assignment.reasoningEffort !== null ||
    !supportsScene(embedding.connection.provider, embedding.type, embedding.name)
  )
    return false;
  const backups = memory.assignment.fallbackModelIds.flatMap((id) => {
    const row = catalog.find((item) => item.modelId === id);
    return row && row.type === "llm" && row.modelId !== memory.modelId ? [row] : [];
  });
  for (const row of backups) {
    const selection = automaticCandidate(
      row.connection.provider,
      row.name,
      "memory",
      row.api ?? memory.assignment.api,
      row.reasoningEfforts,
    );
    if (
      !supportsAssignmentEffort(
        row.connection.provider,
        row.name,
        { ...selection, slot: "memory" },
        row.reasoningEfforts,
      )
    )
      return false;
  }
  for (const row of [memory, embedding, ...backups]) {
    const target = access.remote(row.connection);
    connectionBase(target, access.hostsFor(target));
  }
  return true;
}

export async function loadAgentCapabilities(
  db: DbSelectable,
  settings: SettingsReader,
  access: ModelAccess,
  config?: AgentModelScenes["chat"] | null,
): Promise<AgentCapabilities> {
  const [policyValues, modelRows, assignmentRows] = await Promise.all([
    resolveStrictSettings(settings, {
      chatEnabled: chatEnabledSetting,
      allowSessionModelOverride: allowSessionModelOverrideSetting,
    }),
    db
      .select({
        id: models.id,
        name: models.name,
        displayName: models.displayName,
        type: models.type,
        api: models.api,
        supportsVision: models.supportsVision,
        reasoningEfforts: models.reasoningEfforts,
        provider: connections.provider,
      })
      .from(models)
      .innerJoin(connections, eq(connections.id, models.connectionId))
      .where(eq(models.enabled, true))
      .orderBy(models.displayName, models.name, models.id),
    db
      .select({
        slot: assignments.slot,
        modelId: models.id,
        assignmentModelId: assignments.modelId,
        fallbackModelIds: assignments.fallbackModelIds,
        api: assignments.api,
        modelApi: models.api,
        reasoningEffort: assignments.reasoningEffort,
        name: models.name,
        type: models.type,
        reasoningEfforts: models.reasoningEfforts,
        provider: connections.provider,
        connection: connections,
      })
      .from(assignments)
      .innerJoin(
        models,
        or(
          eq(assignments.modelId, models.id),
          sql`${models.id} = ANY(${assignments.fallbackModelIds})`,
        ),
      )
      .innerJoin(connections, eq(connections.id, models.connectionId))
      .where(eq(models.enabled, true)),
  ]);

  const primaryRows = assignmentRows.filter((row) => row.modelId === row.assignmentModelId);
  const bySlot = new Map(
    primaryRows.map((row) => [
      row.slot,
      {
        slot: row.slot,
        modelId: row.modelId,
        api: row.api ?? row.modelApi,
        reasoningEffort: row.reasoningEffort,
        name: row.name,
        type: row.type,
        reasoningEfforts: row.reasoningEfforts,
        provider: row.provider,
      },
    ]),
  );
  if (config) {
    const model = modelRows.find((item) => item.id === config.modelId);
    if (model) {
      bySlot.set("chat", { ...model, ...config, api: config.api ?? model.api, slot: "chat" });
    } else bySlot.delete("chat");
  }
  const isValidLanguageSlot = (slot: "chat" | "memory") => {
    const row = bySlot.get(slot);
    return (
      !!row &&
      row.type === "llm" &&
      !!row.api &&
      supportsScene(row.provider, "llm", row.name) &&
      supportsAssignmentEffort(row.provider, row.name, row, row.reasoningEfforts)
    );
  };
  const chatRow = bySlot.get("chat");
  const chatReady = policyValues.chatEnabled && isValidLanguageSlot("chat");
  const memorySlot = (slot: "memory" | "memoryEmbedding") => {
    const row = primaryRows.find((item) => item.slot === slot);
    return row && { ...row, assignment: row };
  };
  let memoryEnabled = false;
  try {
    memoryEnabled = validateMemorySlots(
      access,
      memorySlot("memory"),
      memorySlot("memoryEmbedding"),
      assignmentRows,
    );
  } catch {
    // A broken optional Model Connection must not change chat capabilities.
  }
  const speechRow = bySlot.get("attachmentTranscription");
  const transcriptionEnabled =
    !!speechRow &&
    speechRow.type === "asr" &&
    supportsScene(speechRow.provider, "asr", speechRow.name);

  const availableModels: AgentCapabilities["models"] = [];
  for (const row of modelRows) {
    if (row.type !== "llm" || !supportsScene(row.provider, "llm", row.name)) continue;
    const api =
      chatReady && chatRow?.api
        ? sessionModelApi(
            row.provider,
            row.name,
            row.id,
            {
              modelId: chatRow.modelId,
              api: chatRow.api,
            },
            row.reasoningEfforts,
            row.api,
          )
        : undefined;
    availableModels.push({
      id: row.id,
      name: row.name,
      displayName: row.displayName,
      supportsVision: row.supportsVision,
      reasoningEfforts: api
        ? effortOptions(row.provider, row.name, "chat", api, row.reasoningEfforts)
        : undefined,
    });
  }

  return {
    chatReady,
    chatEnabled: policyValues.chatEnabled,
    allowSessionModelOverride: policyValues.allowSessionModelOverride,
    attachmentMaxFiles: AGENT_MEDIA_DEFAULTS.maxFilesPerMessage,
    dictationMaxSizeMb: AGENT_MEDIA_DEFAULTS.dictationMaxSizeMb,
    dictationMaxDurationSeconds: AGENT_MEDIA_DEFAULTS.dictationMaxDurationSeconds,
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
  replacement?: {
    provider: string;
    name: string;
    api?: AgentModelApi | null;
    reasoningEfforts?: string[] | null;
  },
) {
  const current = await tx
    .select()
    .from(assignments)
    .where(or(eq(assignments.modelId, id), arrayContains(assignments.fallbackModelIds, [id])));
  const { agentDefinitions: d, agentDefinitionVersions: v } = schema;
  const references = await tx
    .select({
      draft: d.draft,
      published: {
        modelId: v.modelId,
        api: v.api,
        reasoningEffort: v.reasoningEffort,
        fallbackModelIds: v.fallbackModelIds,
      },
    })
    .from(d)
    .leftJoin(v, eq(d.publishedVersionId, v.id))
    .where(
      and(
        isNull(d.deletedAt),
        or(
          eq(v.modelId, id),
          arrayContains(v.fallbackModelIds, [id]),
          sql`${d.draft}->>'modelId' = ${id}`,
          sql`(${d.draft}->'fallbackModelIds') @> ${JSON.stringify([id])}::jsonb`,
        ),
      ),
    );
  const overrides = references.flatMap(({ draft, published }) =>
    [draft, published].flatMap((config) =>
      config && (config.modelId === id || config.fallbackModelIds.includes(id)) ? [config] : [],
    ),
  );
  for (const assignment of [
    ...current,
    ...overrides.map((row) => ({ ...row, slot: "chat" as const })),
  ]) {
    if (!replacement) throw DomainError.conflict("errors.agentModelInUse");
    if (assignment.modelId !== id) continue;
    // Rebinding keeps the model's database ID and every existing assignment.
    const nextAssignment =
      replacement.api != null && assignment.api !== null
        ? { ...assignment, api: replacement.api }
        : assignment;
    if (
      !supportsAssignmentEffort(
        replacement.provider,
        replacement.name,
        nextAssignment,
        replacement.reasoningEfforts,
      )
    ) {
      throw DomainError.conflict("errors.agentModelEffortInUse");
    }
  }
}

export async function saveScenes(db: Database, scenes: AgentModelScenes) {
  const selected: (typeof assignments.$inferInsert)[] = [];
  const removedSlots: Assignment["slot"][] = [];
  if (scenes.chat) {
    selected.push({ slot: "chat", ...scenes.chat, samplePercent: null });
  } else {
    removedSlots.push("chat");
  }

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

  const embeddingModelId = scenes.knowledge?.embeddingModelId;
  const rerankModelId = scenes.knowledge?.rerankModelId;
  if (embeddingModelId) {
    selected.push({ slot: "knowledgeEmbedding", modelId: embeddingModelId });
  } else {
    removedSlots.push("knowledgeEmbedding");
  }
  if (rerankModelId) {
    selected.push({ slot: "knowledgeRerank", modelId: rerankModelId });
  } else {
    removedSlots.push("knowledgeRerank");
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
    if (selected.length) {
      await validateAssignments(tx, selected);
    }
    const prior = await tx.select().from(assignments).orderBy(assignments.slot).for("update");
    if (selected.length) {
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
    }
    if (removedSlots.length > 0) {
      await tx.delete(assignments).where(inArray(assignments.slot, removedSlots));
    }
    if (prior.find((row) => row.slot === "knowledgeEmbedding")?.modelId !== embeddingModelId) {
      await markKnowledgeBasesForReindex(tx);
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
      !supportsAssignmentEffort(
        item.provider,
        item.model.name,
        {
          slot,
          api: selection.api ?? null,
          reasoningEffort: selection.reasoningEffort ?? null,
        },
        item.model.reasoningEfforts,
      )
    ) {
      throw DomainError.badRequest("errors.agentModelEffortUnsupported");
    }
  }
  return candidates.map(({ model }) => model);
}
