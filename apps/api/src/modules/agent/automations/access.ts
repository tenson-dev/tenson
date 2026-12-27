import { schema, type DbSelectable } from "@tenson/db";
import { type AuthzSnapshot, PERMISSIONS } from "@tenson/shared";
import { and, eq } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { chatConfig, publishedAgents, visibleTo } from "../definitions/access";
import { loadAgentCapabilities } from "../models/scenes";

const { sysUsers: users, agentDefinitions: definitions } = schema;

// The caller must supply a fresh snapshot at each check, including after inference.
export function canRunAutomation(actor: AuthzSnapshot) {
  return (
    actor.permissions.includes(PERMISSIONS.AGENT_CHAT) &&
    actor.permissions.includes(PERMISSIONS.AGENT_AUTOMATION_RUN)
  );
}

export async function agentAutomationOptions(db: DbSelectable, actor: AuthzSnapshot) {
  const [agents, [user]] = await Promise.all([
    db
      .select({ slug: definitions.slug, name: definitions.name })
      .from(definitions)
      .where(visibleTo(actor))
      .orderBy(definitions.name),
    db.select({ email: users.email }).from(users).where(eq(users.id, actor.userId)),
  ]);
  if (!user) throw DomainError.notFound("errors.userNotFound");
  return { agents, userEmail: user.email };
}

export async function requireAutomationModel(
  db: DbSelectable,
  runtime: Pick<ApiRuntime, "settings" | "modelAccess">,
  definition: Awaited<ReturnType<typeof authorizeAutomation>>,
) {
  const capabilities = await loadAgentCapabilities(
    db,
    runtime.settings,
    runtime.modelAccess,
    chatConfig(definition),
  );
  if (!capabilities.chatEnabled) throw DomainError.conflict("errors.chatPaused");
  if (!capabilities.chatReady) throw DomainError.conflict("errors.chatUnconfigured");
}

export async function authorizeAutomation(
  db: DbSelectable,
  actor: AuthzSnapshot,
  agentSlug: string,
) {
  if (!actor.permissions.includes(PERMISSIONS.AGENT_CHAT))
    throw DomainError.forbidden("errors.forbidden");
  const [definition] = await publishedAgents(db)
    .where(and(eq(definitions.slug, agentSlug), visibleTo(actor)))
    .for("share");
  if (!definition) throw DomainError.forbidden("validation.agentAutomationSlug");
  return definition;
}
