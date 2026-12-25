import {
  filterDeptIdsInDataScope,
  schema,
  type Database,
  type DatabaseTransaction,
} from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, desc, eq, inArray } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import { supportsScene } from "../models/scenes";
import { knowledgeScope, knowledgeReference } from "./access";
import { indexStatusAfterEdit } from "./index-state";
import type { KnowledgeFields } from "./route";

const {
  agentKnowledgeBases: bases,
  agentKnowledgeDocuments: documents,
  sysDepartments: departments,
  sysRoles: roles,
  agentModels: models,
  agentModelConnections: connections,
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

const selection = {
  id: models.id,
  name: models.name,
  displayName: models.displayName,
  type: models.type,
  provider: connections.provider,
  connection: connections.name,
};
function choices(db: Database | DatabaseTransaction, ids?: string[]) {
  return db
    .select(selection)
    .from(models)
    .innerJoin(connections, eq(connections.id, models.connectionId))
    .where(
      and(
        eq(models.enabled, true),
        inArray(models.type, ["embedding", "rerank"]),
        ids ? inArray(models.id, ids) : undefined,
      ),
    );
}
function usable(model: Pick<typeof models.$inferSelect, "name" | "type"> & { provider: string }) {
  return model.type === "rerank" || supportsScene(model.provider, model.type, model.name);
}

export function knowledgeService(db: Database) {
  return {
    list(actor: AuthzSnapshot) {
      return db
        .select({
          id: bases.id,
          name: bases.name,
          description: bases.description,
          deptId: bases.deptId,
          allowedRoleIds: bases.allowedRoleIds,
          embeddingModelId: bases.embeddingModelId,
          rerankModelId: bases.rerankModelId,
          chunkStrategy: bases.chunkStrategy,
          parentMaxChars: bases.parentMaxChars,
          chunkSize: bases.chunkSize,
          chunkOverlap: bases.chunkOverlap,
          retrievalTopK: bases.retrievalTopK,
          minScore: bases.minScore,
          rerankMinScore: bases.rerankMinScore,
          excerptMaxChars: bases.excerptMaxChars,
          status: bases.status,
        })
        .from(bases)
        .where(knowledgeScope(actor))
        .orderBy(desc(bases.id));
    },
    async options(actor: AuthzSnapshot) {
      const [all, roleChoices, modelChoices] = await Promise.all([
        db
          .select({ id: departments.id, name: departments.name })
          .from(departments)
          .orderBy(departments.name),
        db.select({ id: roles.id, name: roles.name }).from(roles).orderBy(roles.name),
        choices(db).orderBy(models.name),
      ]);
      const scope = await filterDeptIdsInDataScope(
        db,
        actor,
        all.map((r) => r.id),
        { allowOwnDeptForSelf: true },
      );
      return {
        departments: all.filter((r) => scope.has(r.id)),
        roles: roleChoices,
        models: modelChoices.filter(usable).map(({ id, name, displayName, type, connection }) => ({
          id,
          name: `${connection} / ${displayName || name}`,
          type,
        })),
      };
    },
    async save(actor: AuthzSnapshot, input: KnowledgeFields, id?: number) {
      const { before, after } = await db.transaction(async (tx) => {
        const { deptId, allowedRoleIds, embeddingModelId, rerankModelId } = input;
        const invalid = () => DomainError.badRequest("errors.knowledgeInvalid");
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
        if (allowedRoleIds.length) {
          const found = await tx
            .select({ id: roles.id })
            .from(roles)
            .where(inArray(roles.id, allowedRoleIds))
            .for("key share");
          if (found.length !== allowedRoleIds.length) throw invalid();
        }
        // Take the same model locks as the catalog editor, before locking the base.
        const selected = await choices(
          tx,
          rerankModelId ? [embeddingModelId, rerankModelId] : [embeddingModelId],
        )
          .orderBy(models.id)
          .for("share", { of: models });
        if (
          !selected.some((r) => r.id === embeddingModelId && r.type === "embedding" && usable(r)) ||
          (rerankModelId && !selected.some((r) => r.id === rerankModelId && r.type === "rerank"))
        )
          throw invalid();
        const before = id ? await lockBase(tx, actor, id) : null;
        const data = { ...input, updatedBy: actor.userId };
        const [after] = before
          ? await tx
              .update(bases)
              .set({
                ...data,
                updatedAt: new Date(),
                status: indexStatusAfterEdit(before, embeddingModelId),
              })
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
