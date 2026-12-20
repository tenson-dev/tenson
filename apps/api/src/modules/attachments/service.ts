import { isDeepStrictEqual } from "node:util";

import {
  buildDataScopeFilter,
  type DbSelectable,
  FILE_DATA_SCOPE_COLS,
  schema,
  withDataScope,
} from "@workspace/db";
import {
  type AttachmentFieldRule,
  type AuthzSnapshot,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  FILE_SELECTION_PERMISSIONS,
  FILE_STATUSES,
  hasPermissions,
  validateUploadFileMeta,
} from "@workspace/shared";
import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  not,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { DatabaseTransaction } from "../authz/service";
import { retireDerivatives } from "../storage/derivatives";
import { retireFileHandles } from "../storage/provider-handles";
import {
  chatAttachmentField,
  hasAttachmentReference,
  hasChatReference,
  inChat,
} from "./references";

const { sysFiles, sysAttachments } = schema;

export function lockAttachmentFiles(tx: DatabaseTransaction, ids: number[], skipRetiring = false) {
  // Business saves still reject a File being deleted (FOR UPDATE). KEY SHARE is
  // compatible with a chat writer, so that case waits for its ordered NO KEY UPDATE
  // locks and checks the committed references in a fresh statement.
  const candidates = skipRetiring
    ? tx
        .select({ id: sysFiles.id })
        .from(sysFiles)
        .where(inArray(sysFiles.id, ids))
        .orderBy(sysFiles.id)
        .for("key share", { skipLocked: true })
    : ids;
  return tx
    .select({ id: sysFiles.id })
    .from(sysFiles)
    .where(inArray(sysFiles.id, candidates))
    .orderBy(sysFiles.id)
    .for("no key update");
}

// Both removal paths hold the File locks. Count all remaining chat references,
// including those outside the current User's Data Scope, before retiring media.
export async function removeChatReferences(
  tx: DatabaseTransaction,
  ids: number[],
  selection?: SQL,
) {
  await tx
    .delete(sysAttachments)
    .where(and(inChat, inArray(sysAttachments.fileId, ids), selection));
  const unlinked = await tx
    .select({ id: sysFiles.id })
    .from(sysFiles)
    .where(and(inArray(sysFiles.id, ids), not(hasChatReference(tx, sysFiles.id))));
  if (!unlinked.length) return;
  const retired = unlinked.map((row) => row.id);
  await retireDerivatives(tx, retired);
  await retireFileHandles(tx, retired);
}

export async function writeAttachmentReferences(
  tx: DatabaseTransaction,
  links: (typeof sysAttachments.$inferInsert)[],
  temporary: ReadonlySet<number>,
) {
  if (temporary.size) {
    await tx
      .update(sysFiles)
      .set({ expiresAt: null })
      .where(inArray(sysFiles.id, [...temporary]));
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
}

interface AttachmentEntity {
  readonly entityType: string;
  readonly fields: Readonly<Record<string, AttachmentFieldRule>>;
}

type AttachmentSelections = Partial<Record<string, readonly number[]>>;

/** Call inside the business transaction, after creating or locking the scoped record. */
export async function syncAttachments(
  tx: DatabaseTransaction,
  entity: AttachmentEntity,
  entityId: string,
  fields: AttachmentSelections,
  actor: AuthzSnapshot,
  operation: "create" | "deleteRecord" | { expected: AttachmentSelections },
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
  // The record lock serializes saves. Compare only submitted fields, including their order.
  const stale = typeof operation === "object" && !isDeepStrictEqual(operation.expected, before);
  if (!ids.length && !stale) return before;

  // Save in ID order, excluding other saves, deletion and cleanup. NO KEY UPDATE
  // also lets standalone downloads hold KEY SHARE without rejecting a valid save.
  const locked = await lockAttachmentFiles(tx, ids, true);
  if (locked.length !== ids.length) throw DomainError.badRequest("errors.attachmentUnavailable");

  // Read references in a fresh statement after locking every file. A standalone
  // original may already have other links, but must never carry a cleanup deadline.
  const files = await tx
    .select({
      file: sysFiles,
      referenced: hasAttachmentReference(tx),
      inScope: buildDataScopeFilter(FILE_DATA_SCOPE_COLS, actor) ?? sql<boolean>`true`,
    })
    .from(sysFiles)
    .where(
      and(
        inArray(sysFiles.id, ids),
        or(
          eq(sysFiles.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
          and(eq(sysFiles.bizType, FILE_BIZ_TYPES.STANDALONE), isNull(sysFiles.expiresAt)),
        ),
        eq(sysFiles.status, FILE_STATUSES.READY),
      ),
    );
  if (files.length !== ids.length) throw DomainError.badRequest("errors.attachmentUnavailable");
  const now = new Date();
  const byId = new Map(files.map((row) => [row.file.id, row]));
  // A submitted field replaces its entire ordered set. Only deleting the
  // business record can detach links the editor was unable to see.
  if (
    operation !== "deleteRecord" &&
    previous.some(({ fileId }) => {
      const { file, inScope } = byId.get(fileId)!;
      return file.bizType === FILE_BIZ_TYPES.STANDALONE && !inScope;
    })
  )
    throw DomainError.forbidden("errors.restrictedAttachmentField");
  if (stale) throw DomainError.conflict("errors.attachmentSelectionChanged");
  const canSelect = hasPermissions(
    actor.permissions,
    actor.isSuperAdmin,
    FILE_SELECTION_PERMISSIONS,
  );
  const temporary = new Set<number>();
  const links = selections.flatMap(({ field, ids, rule }) =>
    ids.map((fileId, sortOrder) => {
      const { file, referenced, inScope } = byId.get(fileId)!;
      // Retaining an existing link is independent of who uploaded the file.
      if (!before[field]!.includes(fileId)) {
        if (file.bizType === FILE_BIZ_TYPES.STANDALONE) {
          if (!rule.allowFileSelection)
            throw DomainError.badRequest("errors.invalidAttachmentSelection");
          if (!canSelect || !inScope) throw DomainError.forbidden("errors.attachmentUnavailable");
        } else {
          if (
            referenced ||
            file.createdBy !== actor.userId ||
            !file.expiresAt ||
            file.expiresAt <= now
          ) {
            throw DomainError.badRequest("errors.attachmentUnavailable");
          }
          temporary.add(fileId);
        }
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
  await writeAttachmentReferences(tx, links, temporary);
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
      // Retention counts all business records, including disabled modules and records
      // outside the editor's Data Scope. Chat references alone cannot retain a Business Attachment.
      const business = tx
        .select({ id: sysAttachments.fileId })
        .from(sysAttachments)
        .where(
          and(
            eq(sysAttachments.fileId, sysFiles.id),
            ne(sysAttachments.entityType, chatAttachmentField.entityType),
          ),
        );
      const expired = await tx
        .update(sysFiles)
        .set({ expiresAt: now })
        .where(
          and(
            eq(sysFiles.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
            inArray(
              sysFiles.id,
              removed.map(({ fileId }) => fileId),
            ),
            not(exists(business)),
          ),
        )
        .returning({ id: sysFiles.id });
      if (expired.length)
        await removeChatReferences(
          tx,
          expired.map(({ id }) => id),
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
  actor: AuthzSnapshot,
) {
  return (
    db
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
      // Keep an empty projection for each hidden reference. Callers can mark a
      // field read-only without disclosing hidden file IDs, names or counts.
      .leftJoin(
        sysFiles,
        and(
          eq(sysFiles.id, sysAttachments.fileId),
          or(
            eq(sysFiles.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
            withDataScope(
              FILE_DATA_SCOPE_COLS,
              actor,
              eq(sysFiles.bizType, FILE_BIZ_TYPES.STANDALONE),
            ),
          ),
          eq(sysFiles.status, FILE_STATUSES.READY),
          isNull(sysFiles.expiresAt),
        ),
      )
      .where(
        and(
          eq(sysAttachments.entityType, entity.entityType),
          inArray(sysAttachments.entityId, entityIds),
          inArray(sysAttachments.field, Object.keys(entity.fields)),
        ),
      )
      .orderBy(sysAttachments.entityId, sysAttachments.field, sysAttachments.sortOrder)
  );
}
