import { type DbSelectable, schema } from "@workspace/db";
import {
  type AuthzSnapshot,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  validateUploadFileMeta,
} from "@workspace/shared";
import { and, eq, inArray, isNull, not } from "drizzle-orm";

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

export async function attachFiles(
  tx: DatabaseTransaction,
  entity: AttachmentEntity,
  entityId: string,
  fields: Record<string, readonly number[]>,
  actor: AuthzSnapshot,
) {
  const selections = Object.entries(fields).map(([field, ids]) => {
    const rule = entity.fields[field];
    if (!rule || ids.length > rule.maxFiles || new Set(ids).size !== ids.length) {
      throw DomainError.badRequest("errors.invalidAttachmentSelection");
    }
    return { field, ids, rule };
  });
  const ids = [...new Set(selections.flatMap((selection) => selection.ids))];
  if (!ids.length) return;
  // Cleanup holds the file lock until RustFS acknowledges deletion. Never wait for
  // that object or save a partial selection. Every requested ID must be locked.
  const files = await tx
    .select()
    .from(sysFiles)
    .where(
      and(
        inArray(sysFiles.id, ids),
        not(hasAttachmentReference(tx)),
        eq(sysFiles.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
        eq(sysFiles.createdBy, actor.userId),
        eq(sysFiles.status, FILE_STATUSES.READY),
      ),
    )
    .orderBy(sysFiles.id)
    .for("update", { skipLocked: true });
  const now = Date.now();
  if (
    files.length !== ids.length ||
    files.some((file) => file.expiresAt === null || file.expiresAt.getTime() <= now)
  ) {
    throw DomainError.badRequest("errors.attachmentUnavailable");
  }
  const byId = new Map(files.map((file) => [file.id, file]));
  const links = selections.flatMap(({ field, ids, rule }) =>
    ids.map((fileId, sortOrder) => {
      const file = byId.get(fileId)!;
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
  await tx.update(sysFiles).set({ expiresAt: null }).where(inArray(sysFiles.id, ids));
  await tx.insert(sysAttachments).values(links);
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
