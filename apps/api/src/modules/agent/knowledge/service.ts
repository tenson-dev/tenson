import {
  FILE_DATA_SCOPE_COLS,
  filterDeptIdsInDataScope,
  schema,
  withDataScope,
  type Database,
  type DatabaseTransaction,
} from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import { loadRoleBindingsByRoleId } from "../../authz/bindings";
import { listGovernableRoleOptions } from "../../authz/governance";
import { assertRoleGovernableByActor } from "../../authz/service";
import { loadBindings } from "../definitions/access";
import { knowledgeScope, knowledgeReference } from "./access";
import { embeddingModel, embeddingSlot, rerankAssignment } from "./assignments";
import type { KnowledgeFields } from "./route";
import { KNOWLEDGE_RETRIEVAL_DEFAULTS } from "./settings";

const {
  agentKnowledgeBases: bases,
  agentKnowledgeDocuments: documents,
  sysDepartments: departments,
  sysFiles: files,
  sysRoles: roles,
  agentModels: models,
  agentModelAssignments: assignments,
  sysAttachments: links,
} = schema;

export async function lockBase(tx: DatabaseTransaction, actor: AuthzSnapshot, id: number) {
  const [base] = await tx
    .select()
    .from(bases)
    .where(and(eq(bases.id, id), knowledgeScope(actor)))
    .for("update");
  if (!base) throw DomainError.notFound("errors.notFound");
  return base;
}

export async function releaseDocuments(tx: DatabaseTransaction, ids: number[]) {
  if (ids.length)
    await tx
      .delete(links)
      .where(
        and(
          eq(links.entityType, knowledgeReference.entityType),
          inArray(links.entityId, ids.map(String)),
        ),
      );
}

export function knowledgeService(db: Database) {
  return {
    async list(actor: AuthzSnapshot) {
      const [rows, stats, bindings] = await Promise.all([
        db
          .select({
            id: bases.id,
            name: bases.name,
            description: bases.description,
            deptId: bases.deptId,
            allowedRoleIds: bases.allowedRoleIds,
            status: bases.status,
          })
          .from(bases)
          .where(knowledgeScope(actor))
          .orderBy(desc(bases.id)),
        db
          .select({
            knowledgeBaseId: documents.knowledgeBaseId,
            documentCount: sql<number>`count(*)::int`,
            chunkCount: sql<number>`coalesce(sum(${documents.chunkCount}), 0)::int`,
          })
          .from(documents)
          .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
          .innerJoin(files, eq(files.id, documents.fileId))
          .where(and(knowledgeScope(actor), withDataScope(FILE_DATA_SCOPE_COLS, actor)))
          .groupBy(documents.knowledgeBaseId),
        loadBindings(db, actor),
      ]);
      const counts = new Map(stats.map((row) => [row.knowledgeBaseId, row]));
      return rows.map((row) => {
        const stat = counts.get(row.id);
        return {
          ...row,
          documentCount: stat?.documentCount ?? 0,
          chunkCount: stat?.chunkCount ?? 0,
          boundAgents: bindings((config) => config.knowledgeBaseIds.includes(row.id)),
        };
      });
    },
    async options(actor: AuthzSnapshot) {
      const [all, roleChoices, assigned] = await Promise.all([
        db
          .select({ id: departments.id, name: departments.name })
          .from(departments)
          .orderBy(departments.name),
        listGovernableRoleOptions(db, actor),
        db
          .select({ slot: assignments.slot, name: models.name, displayName: models.displayName })
          .from(assignments)
          .innerJoin(models, or(and(embeddingSlot, embeddingModel), rerankAssignment)),
      ]);
      const scope = await filterDeptIdsInDataScope(
        db,
        actor,
        all.map((r) => r.id),
        { allowOwnDeptForSelf: true },
      );
      const embedding = assigned.find((row) => row.slot === "knowledgeEmbedding");
      const rerank = assigned.find((row) => row.slot === "knowledgeRerank");
      return {
        departments: all.filter((r) => scope.has(r.id)),
        roles: roleChoices,
        knowledgeReady: !!embedding,
        embeddingModelName: embedding ? embedding.displayName || embedding.name : null,
        rerankModelName: rerank ? rerank.displayName || rerank.name : null,
        defaults: {
          retrievalTopK: KNOWLEDGE_RETRIEVAL_DEFAULTS.retrievalTopK,
          minScore: KNOWLEDGE_RETRIEVAL_DEFAULTS.minScore ?? null,
        },
      };
    },
    async save(actor: AuthzSnapshot, input: KnowledgeFields, id?: number) {
      const { before, after } = await db.transaction(async (tx) => {
        const { deptId, allowedRoleIds } = input;
        const invalid = () => DomainError.badRequest("errors.knowledgeInvalid");
        const before = id ? await lockBase(tx, actor, id) : null;
        const scope = await filterDeptIdsInDataScope(tx, actor, [deptId], {
          allowOwnDeptForSelf: true,
        });
        if (
          !scope.has(deptId) ||
          (!actor.isSuperAdmin &&
            allowedRoleIds.length &&
            !allowedRoleIds.some((r) => actor.roleIds.includes(r)))
        )
          throw DomainError.forbidden("errors.knowledgeInvalid");
        const [dept] = await tx
          .select({ id: departments.id })
          .from(departments)
          .where(eq(departments.id, deptId))
          .for("key share");
        if (!dept) throw invalid();
        if (new Set(allowedRoleIds).size !== allowedRoleIds.length) throw invalid();
        // Enforce unified ADR-0039 Role governance on both previous and proposed roles
        // so non-Super-Admins cannot bind or strip roles outside their governance boundary.
        const roleIds = actor.isSuperAdmin
          ? allowedRoleIds
          : [...new Set([...(before?.allowedRoleIds ?? []), ...allowedRoleIds])];
        if (roleIds.length) {
          const found = await tx
            .select({ id: roles.id, code: roles.code, dataScope: roles.dataScope })
            .from(roles)
            .where(inArray(roles.id, roleIds))
            .orderBy(roles.id)
            .for("key share");
          if (found.length !== roleIds.length) throw invalid();
          if (!actor.isSuperAdmin) {
            const bindings = await loadRoleBindingsByRoleId(tx, roleIds);
            for (const role of found)
              await assertRoleGovernableByActor(tx, actor, role, bindings.get(role.id));
          }
        }
        const data = { ...input, updatedBy: actor.userId };
        const [after] = before
          ? await tx
              .update(bases)
              .set({ ...data, updatedAt: new Date() })
              .where(eq(bases.id, before.id))
              .returning()
          : await tx
              .insert(bases)
              .values({ ...data, createdBy: actor.userId })
              .returning();
        return { before, after: after! };
      });
      recordAuditDiff({ before, after });
      return { id: after.id };
    },
    async remove(actor: AuthzSnapshot, id: number) {
      const before = await db.transaction(async (tx) => {
        const base = await lockBase(tx, actor, id);
        const docs = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(eq(documents.knowledgeBaseId, id));
        await releaseDocuments(
          tx,
          docs.map((r) => r.id),
        );
        await tx.delete(bases).where(eq(bases.id, id));
        return base;
      });
      recordAuditDiff({ before, after: null });
      return { deleted: true as const };
    },
  };
}
