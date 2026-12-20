import { schema, type Database } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, eq } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { resolveAgent } from "../definitions/access";
import { chatConfig } from "../definitions/service";
import { resolveOverrideChatApi, supportsAssignmentEffort } from "../models/reasoning";
import type { RunBody } from "./schema";

const {
  agentModelAssignments: assignments,
  agentModels: models,
  agentModelConnections: connections,
} = schema;
export const enabledLanguageModel = and(eq(models.type, "llm"), eq(models.enabled, true));

export async function regressionTarget(db: Database, actor: AuthzSnapshot, input: RunBody) {
  const definition = await resolveAgent(db, actor, input.agentSlug);
  const configured = chatConfig(definition);
  const [global] = configured
    ? []
    : await db.select().from(assignments).where(eq(assignments.slot, "chat"));
  const base = configured ?? global;
  const modelId = input.modelId ?? base?.modelId;
  if (!modelId) throw DomainError.badRequest("errors.agentModelSceneInvalid");
  const [model] = await db
    .select({ name: models.name, provider: connections.provider })
    .from(models)
    .innerJoin(connections, eq(connections.id, models.connectionId))
    .where(and(eq(models.id, modelId), enabledLanguageModel));
  if (!model) throw DomainError.badRequest("errors.agentModelSceneInvalid");
  const same = base?.modelId === modelId;
  const reasoningEffort = same ? base.reasoningEffort : null;
  let api =
    same && base.api
      ? base.api
      : resolveOverrideChatApi(model.provider, model.name, base?.api ?? "chat-completions");
  // Candidates do not inherit the primary's effort. Some require an explicit one on Chat Completions.
  if (
    !same &&
    api === "chat-completions" &&
    !supportsAssignmentEffort(model.provider, model.name, { slot: "chat", api, reasoningEffort })
  )
    api = "responses";
  const config = { modelId, api, reasoningEffort, attemptTimeoutMs: base?.attemptTimeoutMs };
  return { systemPrompt: definition.systemPrompt, modelName: model.name, config };
}
