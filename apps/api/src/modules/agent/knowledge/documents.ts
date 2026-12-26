import { schema, withDataScope, FILE_DATA_SCOPE_COLS, type DatabaseTransaction } from "@tenson/db";
import {
  type AuthzSnapshot,
  FILE_SELECTION_PERMISSIONS,
  hasPermissions,
  KNOWLEDGE_MIME_EXTENSIONS,
  validateUploadFileMeta,
} from "@tenson/shared";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../../middlewares/audit";
import { lockAttachmentFiles, writeAttachmentReferences } from "../../attachments/service";
import { knowledgeReference, knowledgeScope } from "./access";
import { activeEmbedding } from "./assignments";
import { lockBase, releaseDocuments } from "./service";

const {
  agentKnowledgeBases: bases,
  agentKnowledgeDocuments: documents,
  agentKnowledgeChunks: chunks,
  agentKnowledgeSections: sections,
  sysFiles: files,
} = schema;
export const sectionOfChunk = and(
  eq(sections.id, chunks.sectionId),
  eq(sections.documentId, chunks.documentId),
  eq(sections.knowledgeBaseId, chunks.knowledgeBaseId),
);
const jobFields = { id: documents.id, attempt: documents.attempt };
const unavailable = () => DomainError.conflict("errors.knowledgeState");
const missing = () => DomainError.notFound("errors.notFound");

// Callers must join the base, document and original File. A completed batch
// is searchable only after publication in the base's current embedding space.
export function publishedDocument(actor: AuthzSnapshot) {
  return and(
    knowledgeScope(actor),
    withDataScope(FILE_DATA_SCOPE_COLS, actor, eq(files.status, "ready"), isNull(files.expiresAt)),
    eq(bases.status, "ready"),
    eq(documents.status, "ready"),
    eq(documents.embeddingFingerprint, bases.embeddingFingerprint),
  );
}

async function originals(tx: DatabaseTransaction, actor: AuthzSnapshot, ids: number[]) {
  if (!hasPermissions(actor.permissions, actor.isSuperAdmin, FILE_SELECTION_PERMISSIONS))
    throw DomainError.forbidden("errors.attachmentUnavailable");
  await lockAttachmentFiles(tx, ids);
  const selectedFiles = await tx
    .select()
    .from(files)
    .where(
      withDataScope(
        FILE_DATA_SCOPE_COLS,
        actor,
        inArray(files.id, ids),
        eq(files.bizType, "standalone"),
        eq(files.status, "ready"),
        isNull(files.expiresAt),
      ),
    );
  if (
    selectedFiles.length !== ids.length ||
    selectedFiles.some(
      (file) =>
        !validateUploadFileMeta({
          fileName: file.originalName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          allowedMimeExtensions: KNOWLEDGE_MIME_EXTENSIONS,
        }).ok,
    )
  )
    throw DomainError.badRequest("errors.knowledgeFile");
}

export function documentService({ db, knowledgeIndex }: ApiRuntime) {
  const index = async (
    actor: AuthzSnapshot,
    baseId: number,
    apiKeyId: string | undefined,
    operation:
      | { kind: "import"; fileIds: number[] }
      | { kind: "retry"; documentId: number }
      | { kind: "rebuild" },
  ) => {
    if (!knowledgeIndex) throw unavailable();
    const jobs = await db.transaction(async (tx) => {
      // Assignment changes lock models and assignments before invalidating bases.
      const [embedding] = await activeEmbedding(tx).for("share");
      const base = await lockBase(tx, actor, baseId);
      if (!embedding) throw unavailable();
      const within = eq(documents.knowledgeBaseId, baseId);
      if (operation.kind === "import") {
        if (base.status === "needs_reindex") throw unavailable();
        const { fileIds } = operation;
        await originals(tx, actor, fileIds);
        if (await tx.$count(documents, and(within, inArray(documents.fileId, fileIds))))
          throw DomainError.conflict("errors.knowledgeFile");
        const created = await tx
          .insert(documents)
          .values(
            fileIds.map((fileId) => ({
              knowledgeBaseId: baseId,
              fileId,
              createdBy: actor.userId,
              updatedBy: actor.userId,
            })),
          )
          .returning({ ...jobFields, fileId: documents.fileId });
        await writeAttachmentReferences(
          tx,
          created.map((doc) => ({
            fileId: doc.fileId,
            entityType: knowledgeReference.entityType,
            entityId: String(doc.id),
            field: "document",
            sortOrder: 0,
            linkedBy: actor.userId,
          })),
          new Set(),
        );
        return created;
      }
      const selection = and(
        within,
        ne(documents.status, "revoked"),
        operation.kind === "retry" ? eq(documents.id, operation.documentId) : undefined,
      );
      const selected = await tx
        .select({ fileId: documents.fileId, status: documents.status })
        .from(documents)
        .innerJoin(files, eq(files.id, documents.fileId))
        .where(
          and(
            selection,
            operation.kind === "retry" ? withDataScope(FILE_DATA_SCOPE_COLS, actor) : undefined,
          ),
        );
      if (operation.kind === "retry") {
        if (!selected.length) throw missing();
        if (base.status === "needs_reindex") throw unavailable();
      }
      // Rebuild covers the entire base. Authorize every original before exposing
      // whether any document is currently being indexed.
      if (selected.length)
        await originals(
          tx,
          actor,
          selected.map((doc) => doc.fileId),
        );
      if (
        base.status === "ready" &&
        selected.some((row) => row.status === "pending" || row.status === "processing")
      )
        throw unavailable();
      if (operation.kind === "rebuild") {
        // Withdraw every previous vector before opening the base for new work.
        await tx
          .update(bases)
          .set({
            status: "ready",
            embeddingFingerprint: null,
            updatedBy: actor.userId,
            updatedAt: new Date(),
          })
          .where(eq(bases.id, baseId));
      }
      await tx
        .delete(chunks)
        .where(
          and(
            eq(chunks.knowledgeBaseId, baseId),
            operation.kind === "retry" ? eq(chunks.documentId, operation.documentId) : undefined,
          ),
        );
      await tx
        .delete(sections)
        .where(
          and(
            eq(sections.knowledgeBaseId, baseId),
            operation.kind === "retry" ? eq(sections.documentId, operation.documentId) : undefined,
          ),
        );
      return tx
        .update(documents)
        .set({
          attempt: sql`gen_random_uuid()`,
          updatedBy: actor.userId,
          updatedAt: new Date(),
          status: "pending",
          chunkCount: 0,
          embeddingFingerprint: null,
          error: null,
        })
        .where(selection)
        .returning(jobFields);
    });
    await recordCommittedAuditDiff(
      { meta: { operation: operation.kind, baseId, documentIds: jobs.map((j) => j.id) } },
      202,
    );
    await knowledgeIndex.enqueue(jobs.map(({ id, attempt }) => ({ id, attempt, apiKeyId })));
    return { accepted: jobs.length };
  };
  return {
    index,
    async list(actor: AuthzSnapshot, id: number) {
      const [base] = await db
        .select({ id: bases.id })
        .from(bases)
        .where(and(knowledgeScope(actor), eq(bases.id, id)));
      if (!base) throw missing();
      return db
        .select({
          id: documents.id,
          fileId: documents.fileId,
          name: files.originalName,
          status: documents.status,
          chunkCount: documents.chunkCount,
          error: documents.error,
          embeddingFingerprint: documents.embeddingFingerprint,
        })
        .from(documents)
        .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
        .innerJoin(files, eq(files.id, documents.fileId))
        .where(
          and(eq(bases.id, id), knowledgeScope(actor), withDataScope(FILE_DATA_SCOPE_COLS, actor)),
        )
        .orderBy(desc(documents.id));
    },
    async preview(
      actor: AuthzSnapshot,
      id: number,
      documentId: number,
      page: number,
      pageSize: number,
    ) {
      const filter = and(eq(bases.id, id), eq(documents.id, documentId), publishedDocument(actor));
      const [doc] = await db
        .select({ total: documents.chunkCount })
        .from(documents)
        .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
        .innerJoin(files, eq(files.id, documents.fileId))
        .where(filter);
      if (!doc) throw missing();
      const items = await db
        .select({
          ordinal: chunks.ordinal,
          location: chunks.location,
          content: chunks.content,
          headingPath: chunks.headingPath,
          sectionId: chunks.sectionId,
          section: {
            ordinal: sections.ordinal,
            location: sections.location,
            headingPath: sections.headingPath,
            content: sections.content,
          },
        })
        .from(chunks)
        .leftJoin(sections, sectionOfChunk)
        .innerJoin(
          documents,
          and(
            eq(chunks.documentId, documents.id),
            eq(chunks.knowledgeBaseId, documents.knowledgeBaseId),
          ),
        )
        .innerJoin(bases, eq(bases.id, documents.knowledgeBaseId))
        .innerJoin(files, eq(files.id, documents.fileId))
        .where(filter)
        .orderBy(chunks.ordinal)
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      return { total: doc.total, items };
    },
    async remove(actor: AuthzSnapshot, id: number, documentId: number) {
      const before = await db.transaction(async (tx) => {
        await lockBase(tx, actor, id);
        const [row] = await tx
          .delete(documents)
          .where(
            and(
              eq(documents.id, documentId),
              eq(documents.knowledgeBaseId, id),
              inArray(
                documents.fileId,
                tx
                  .select({ id: files.id })
                  .from(files)
                  .where(withDataScope(FILE_DATA_SCOPE_COLS, actor)),
              ),
            ),
          )
          .returning({
            id: documents.id,
            fileId: documents.fileId,
            knowledgeBaseId: documents.knowledgeBaseId,
          });
        if (!row) throw missing();
        await releaseDocuments(tx, [documentId]);
        return row;
      });
      recordAuditDiff({ before, after: null, meta: { operation: "removeDocument" } });
      return { deleted: true as const };
    },
  };
}
