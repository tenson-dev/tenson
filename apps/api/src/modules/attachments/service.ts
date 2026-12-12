import { type DbSelectable, schema } from "@workspace/db";
import {
  type AuthzSnapshot,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  validateUploadFileMeta,
} from "@workspace/shared";
import { and, eq, inArray, isNull, not, notInArray, or, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { DatabaseTransaction } from "../authz/service";
import { hasAttachmentReference } from "./references";

const { sysFiles, sysAttachments } = schema;

interface AttachmentEntity {
  readonly entityType: string;
  readonly fields: Readonly<
    Record<
      string,
      {
        readonly maxFiles: number;
        readonly maxSizeBytes: number;
        readonly allowedExtensions: readonly string[];
      }
    >
  >;
}

/** Call inside the business transaction, after creating or locking the scoped record. */
export async function syncAttachments(
  tx: DatabaseTransaction,
  entity: AttachmentEntity,
  entityId: string,
  fields: Partial<Record<string, readonly number[]>>,
  actor: AuthzSnapshot,
) {
  const selections = Object.entries(fields).map(([field, ids]) => {
    const rule = entity.fields[field];
    if (!rule || !ids || ids.length > rule.maxFiles || new Set(ids).size !== ids.length) {
      throw DomainError.badRequest("errors.invalidAttachmentSelection");
    }
    return { field, ids, rule };
  });
  const forRecord = and(
    eq(sysAttachments.entityType, entity.entityType),
    eq(sysAttachments.entityId, entityId),
  );
  const previous = await tx
    .select({ field: sysAttachments.field, fileId: sysAttachments.fileId })
    .from(sysAttachments)
    .where(and(forRecord, inArray(sysAttachments.field, Object.keys(fields))))
    .orderBy(sysAttachments.field, sysAttachments.sortOrder);
  const byField = Object.groupBy(previous, (link) => link.field);
  const before = Object.fromEntries(
    selections.map(({ field }) => [field, byField[field]?.map(({ fileId }) => fileId) ?? []]),
  );
  const ids = [
    ...new Set([...previous.map(({ fileId }) => fileId), ...selections.flatMap(({ ids }) => ids)]),
  ];
  if (!ids.length) return before;

  // New, retained and removed files share one lock order. Cleanup holds the same
  // lock through deletion, so a skipped file invalidates the entire submission.
  const files = await tx
    .select({ file: sysFiles, referenced: hasAttachmentReference(tx) })
    .from(sysFiles)
    .where(
      and(
        inArray(sysFiles.id, ids),
        eq(sysFiles.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
        eq(sysFiles.status, FILE_STATUSES.READY),
      ),
    )
    .orderBy(sysFiles.id)
    .for("update", { skipLocked: true });
  if (files.length !== ids.length) throw DomainError.badRequest("errors.attachmentUnavailable");
  const now = new Date();
  const byId = new Map(files.map((row) => [row.file.id, row]));
  const added = new Set<number>();
  const links = selections.flatMap(({ field, ids, rule }) =>
    ids.map((fileId, sortOrder) => {
      const { file, referenced } = byId.get(fileId)!;
      // Retaining an existing link is independent of who uploaded the file.
      if (!before[field]!.includes(fileId)) {
        if (
          referenced ||
          file.createdBy !== actor.userId ||
          !file.expiresAt ||
          file.expiresAt <= now
        ) {
          throw DomainError.badRequest("errors.attachmentUnavailable");
        }
        added.add(fileId);
      }
      const validation = validateUploadFileMeta({
        fileName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        maxSizeBytes: Math.min(rule.maxSizeBytes, DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES),
      });
      if (!validation.ok)
        throw DomainError.badRequest(validation.messageKey, validation.messageParams);
      if (!rule.allowedExtensions.includes(validation.extension))
        throw DomainError.badRequest("errors.attachmentFormat");
      return {
        fileId,
        entityType: entity.entityType,
        entityId,
        field,
        sortOrder,
        linkedBy: actor.userId,
      };
    }),
  );
  if (added.size) {
    await tx
      .update(sysFiles)
      .set({ expiresAt: null })
      .where(inArray(sysFiles.id, [...added]));
  }
  if (links.length) {
    // Reordering keeps the original link's actor and creation time.
    await tx
      .insert(sysAttachments)
      .values(links)
      .onConflictDoUpdate({
        target: [
          sysAttachments.entityType,
          sysAttachments.entityId,
          sysAttachments.field,
          sysAttachments.fileId,
        ],
        set: { sortOrder: sql`excluded.sort_order` },
      });
  }
  if (previous.length) {
    const removed = await tx
      .delete(sysAttachments)
      .where(
        and(
          forRecord,
          or(
            ...selections.map(({ field, ids }) =>
              and(eq(sysAttachments.field, field), notInArray(sysAttachments.fileId, [...ids])),
            ),
          ),
        ),
      )
      .returning({ fileId: sysAttachments.fileId });
    if (removed.length) {
      await tx
        .update(sysFiles)
        .set({ expiresAt: now })
        .where(
          and(
            inArray(
              sysFiles.id,
              removed.map(({ fileId }) => fileId),
            ),
            not(hasAttachmentReference(tx)),
          ),
        );
    }
  }
  return before;
}

/** The caller supplies the records already selected through its business Data Scope. */
export async function readAttachments(
  db: DbSelectable,
  entity: AttachmentEntity,
  entityIds: readonly string[],
) {
  return db
    .select({
      entityId: sysAttachments.entityId,
      field: sysAttachments.field,
      file: {
        id: sysFiles.id,
        originalName: sysFiles.originalName,
        mimeType: sysFiles.mimeType,
        sizeBytes: sysFiles.sizeBytes,
      },
    })
    .from(sysAttachments)
    .innerJoin(sysFiles, eq(sysFiles.id, sysAttachments.fileId))
    .where(
      and(
        eq(sysAttachments.entityType, entity.entityType),
        inArray(sysAttachments.entityId, entityIds),
        inArray(sysAttachments.field, Object.keys(entity.fields)),
        eq(sysFiles.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
        eq(sysFiles.status, FILE_STATUSES.READY),
        isNull(sysFiles.expiresAt),
      ),
    )
    .orderBy(sysAttachments.entityId, sysAttachments.field, sysAttachments.sortOrder);
}
