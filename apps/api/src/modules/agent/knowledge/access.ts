import type { AgentAuthContext } from "@tenson/agent/server";
import { schema, withDataScope, type DbSelectable } from "@tenson/db";
import { hasPermissions, KNOWLEDGE_FILES, PERMISSIONS, type AuthzSnapshot } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { and, inArray, arrayOverlaps, eq, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { createApiTranslator } from "../../../lib/http/i18n";
import { hasActiveUserSession } from "../../sessions/store";
import type { AgentServices } from "../chat/runtime";
import { visibleTo } from "../definitions/access";
import { agentPrincipal } from "../policy/principal";

const { agentKnowledgeBases: bases, agentKnowledgeDocuments: documents } = schema;

// Role visibility can only narrow the Department and creator boundary.
export function knowledgeScope(actor: AuthzSnapshot) {
  return withDataScope(
    bases,
    actor,
    actor.isSuperAdmin
      ? undefined
      : or(
          sql`cardinality(${bases.allowedRoleIds}) = 0`,
          actor.roleIds.length ? arrayOverlaps(bases.allowedRoleIds, actor.roleIds) : undefined,
        ),
  );
}

export function knowledgeBinding(
  db: DbSelectable,
  actor: AuthzSnapshot,
  definitionId?: number,
  definitionVersionId?: number,
) {
  if (definitionId === undefined) return;
  const { agentDefinitionVersions: versions, agentDefinitions: definitions } = schema;
  // Intersect the live published version with the run's pinned version: revocations take effect
  // immediately, while newly added bindings in later versions cannot expand an in-flight run.
  const published = inArray(
    bases.id,
    db
      .select({ id: sql<number>`unnest(${versions.knowledgeBaseIds})` })
      .from(versions)
      .innerJoin(definitions, eq(definitions.publishedVersionId, versions.id))
      .where(and(eq(definitions.id, definitionId), visibleTo(actor))),
  );
  if (definitionVersionId === undefined) return published;
  const pinned = inArray(
    bases.id,
    db
      .select({ id: sql<number>`unnest(${versions.knowledgeBaseIds})` })
      .from(versions)
      .where(and(eq(versions.id, definitionVersionId), eq(versions.definitionId, definitionId))),
  );
  return and(published, pinned);
}

export type KnowledgeIdentity = Pick<
  AgentAuthContext,
  "userId" | "apiKeyId" | "sessionId" | "automationId"
> & {
  definitionId?: number;
  definitionVersionId?: number;
};

// Network calls must not hold User or Role locks. Reauthorize after each
// call before disclosing chunks to the next model or the caller.
export function currentKnowledgeActor(runtime: AgentServices, identity: KnowledgeIdentity) {
  const permission =
    identity.definitionId === undefined ? PERMISSIONS.AGENT_KNOWLEDGE_LIST : PERMISSIONS.AGENT_CHAT;
  return runtime.db.transaction(async (tx) => {
    const actor = await agentPrincipal(tx, runtime, identity);
    if (
      !actor ||
      !hasPermissions(actor.permissions, actor.isSuperAdmin, permission) ||
      (!identity.automationId &&
        !identity.apiKeyId &&
        (!identity.sessionId ||
          !(await hasActiveUserSession(tx, identity.userId, identity.sessionId))))
    )
      throw DomainError.forbidden("errors.forbidden");
    return actor;
  });
}

export const knowledgeReference = {
  entityType: "knowledge_document",
  detailPath: "/agent/knowledge",
  fields: { document: KNOWLEDGE_FILES },
  visibleRecords(db: DbSelectable, actor: AuthzSnapshot) {
    return db
      .select({
        entityId: sql<string>`${documents.id}::text`.as("visible_record_id"),
        recordNo: sql<string>`${bases.id}::text`.as("visible_record_no"),
      })
      .from(documents)
      .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
      .where(
        hasPermissions(actor.permissions, actor.isSuperAdmin, PERMISSIONS.AGENT_KNOWLEDGE_LIST)
          ? knowledgeScope(actor)
          : sql`false`,
      )
      .as("visible_records");
  },
  summary(recordNo: string, locale: Locale) {
    const t = createApiTranslator(locale);
    return {
      recordNo,
      entityName: t("knowledge.name"),
      fieldNames: { document: t("knowledge.document") },
    };
  },
};
