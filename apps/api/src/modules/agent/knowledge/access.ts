import { schema, withDataScope, type DbSelectable } from "@tenson/db";
import { hasPermissions, KNOWLEDGE_FILES, PERMISSIONS, type AuthzSnapshot } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { arrayOverlaps, eq, or, sql } from "drizzle-orm";

import { createApiTranslator } from "../../../lib/i18n";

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
