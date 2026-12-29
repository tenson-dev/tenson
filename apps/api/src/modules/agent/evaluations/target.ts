import { z } from "@hono/zod-openapi";
import { schema, type DatabaseTransaction } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, eq } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { chatConfig, registeredFor, visibleTo } from "../definitions/access";
import { automaticCandidate } from "../models/reasoning";
import { modelScenes } from "../models/schema";
import type { RunBody } from "./schema";

const {
  agentDefinitions: agents,
  agentDefinitionVersions: versions,
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
export const enabledLanguageModel = and(eq(models.type, "llm"), eq(models.enabled, true));

export async function freezeTarget(db: DatabaseTransaction, actor: AuthzSnapshot, input: RunBody) {
  const isDraft = input.target === "draft";
  // Hold the published pointer and draft together until the queued row is durable.
  const [row] = await db
    .select({ draft: agents.draft, version: versions })
    .from(agents)
    .leftJoin(
      versions,
      !isDraft && input.versionNumber !== undefined
        ? and(eq(versions.definitionId, agents.id), eq(versions.versionNumber, input.versionNumber))
        : eq(versions.id, agents.publishedVersionId),
    )
    .where(and(eq(agents.slug, input.agentSlug), isDraft ? registeredFor(actor) : visibleTo(actor)))
    .for("share", { of: agents });
  const definition = isDraft ? row?.draft : row?.version;
  if (!row || !definition) throw DomainError.notFound("errors.notFound");
  const configured = chatConfig(definition);
  const [global] = configured
    ? []
    : await db.select().from(assignments).where(eq(assignments.slot, "chat"));
  const base = configured ?? global;
  const modelId = input.modelId ?? base?.modelId;
  if (!modelId) throw DomainError.badRequest("errors.agentModelSceneInvalid");
  const [model] = await db
    .select({
      name: models.name,
      provider: connections.provider,
      connectionId: connections.id,
      connectionVersion: connections.accessVersion,
    })
    .from(models)
    .innerJoin(connections, eq(connections.id, models.connectionId))
    .where(and(eq(models.id, modelId), enabledLanguageModel));
  if (!model) throw DomainError.badRequest("errors.agentModelSceneInvalid");
  const selection =
    base?.modelId === modelId && base.api
      ? { api: base.api, reasoningEffort: base.reasoningEffort }
      : automaticCandidate(model.provider, model.name, "chat", base?.api ?? "chat-completions");
  // Freeze the effective assignment and model target identity so in-place model/connection
  // edits between enqueue and worker execution cannot silently run against a different model.
  return {
    definitionVersionId: isDraft ? null : row.version!.id,
    definitionVersionNumber: isDraft ? null : row.version!.versionNumber,
    isDraft,
    baseVersionNumber: isDraft ? (row.version?.versionNumber ?? null) : null,
    promptSnapshot: definition.systemPrompt,
    modelName: model.name,
    configSnapshot: {
      modelConfig: { modelId, ...selection, attemptTimeoutMs: base?.attemptTimeoutMs },
      modelTarget: {
        modelId,
        name: model.name,
        connectionId: model.connectionId,
        connectionVersion: model.connectionVersion,
      },
      modelName: model.name,
      bindingCounts: {
        tools: definition.tools.length,
        skills: definition.skillIds.length,
        knowledgeBases: definition.knowledgeBaseIds.length,
        mcpServers: definition.mcpServerIds.length,
      },
    },
  };
}

const pinnedModelTargetSchema = z.object({
  modelId: z.string(),
  name: z.string(),
  connectionId: z.string(),
  connectionVersion: z.number().int(),
});
const snapshot = z.object({
  modelConfig: modelScenes.shape.chat.unwrap(),
  modelTarget: pinnedModelTargetSchema.optional(),
});
export function regressionTarget(
  run: Pick<typeof schema.agentEvalRuns.$inferSelect, "promptSnapshot" | "configSnapshot">,
) {
  if (run.promptSnapshot === null) throw new Error("Missing evaluation prompt snapshot");
  const parsed = snapshot.parse(run.configSnapshot);
  return {
    systemPrompt: run.promptSnapshot,
    config: parsed.modelConfig,
    pinnedTarget: parsed.modelTarget,
  };
}
