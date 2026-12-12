import { Readable } from "node:stream";

import {
  buildDataScopeFilter,
  type Database,
  FILE_DATA_SCOPE_COLS,
  schema,
  withDataScope,
} from "@workspace/db";
import {
  type AuthzSnapshot,
  type ClientUploadFileBizType,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  DEFAULT_PRESIGNED_URL_TTL_SECONDS,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  type FileBizType,
  sanitizeFileName,
  validateUploadFileMeta,
} from "@workspace/shared";
import { and, count, eq, exists, gt, inArray, isNull, lte, ne, not, or, sql } from "drizzle-orm";

import { DomainError, type ErrorMessageKey } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  type AttachmentTarget,
  hasAttachmentReference,
  visibleAttachmentReferences,
} from "../attachments/references";
import type { DatabaseTransaction } from "../authz/service";
import {
  DELETE_OBJECTS_BATCH_SIZE,
  generateObjectKey,
  type ObjectStorageClient,
  type UploadStreamRequest,
} from "./s3";
import type { FileDownloadUrlResponseDto, FileItemDto, PresignUploadResponseDto } from "./schema";

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export class ManagedFileUploadError extends Error {}

async function uploadManagedObject(storage: ObjectStorageClient, request: UploadStreamRequest) {
  try {
    await storage.uploadStream(request);
    const head = await storage.headObject(request.key);
    if (!head.exists) throw new Error("Managed file upload is missing");
    return head.sizeBytes;
  } catch (cause) {
    // A failed workbook producer can also reject the upload. Keep its original business error.
    if (request.body instanceof Readable && request.body.errored) throw request.body.errored;
    throw new ManagedFileUploadError("Could not upload the managed file", { cause });
  }
}

export interface CreatePresignedUploadInput {
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly bizType: ClientUploadFileBizType;
}

export type CreateManagedFileFromStreamInput = {
  readonly originalName: string;
  readonly mimeType: string;
  readonly extension: string;
  readonly deptId: number;
  readonly createdBy: string;
  readonly expiresAt: Date;
  readonly body: Readable | Uint8Array | Buffer;
} & (
  | { readonly bizType: typeof FILE_BIZ_TYPES.EXPORT_ARTIFACT }
  | { readonly bizType: typeof FILE_BIZ_TYPES.IMPORT_ERROR_REPORT; readonly importModule: string }
);

export interface FileStorageServiceOptions {
  readonly db: Database;
  readonly storage: ObjectStorageClient;
  readonly maxUploadSizeBytes?: number;
  readonly presignedUrlTtlSeconds?: number;
}

function toFileItemDto(row: schema.FileRow): FileItemDto {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    bizType: row.bizType,
    status: row.status,
    deptId: row.deptId,
    createdBy: row.createdBy,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toFileAuditSnapshot(row: schema.FileRow) {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    bizType: row.bizType,
    status: row.status,
    deptId: row.deptId,
    createdBy: row.createdBy,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
  };
}

function isManagedBizType(bizType: FileBizType): boolean {
  return (
    bizType === FILE_BIZ_TYPES.EXPORT_ARTIFACT || bizType === FILE_BIZ_TYPES.IMPORT_ERROR_REPORT
  );
}

function assertConfirmable(file: schema.FileRow) {
  if (file.status === FILE_STATUSES.CLEANED) {
    throw DomainError.conflict("errors.uploadRecordRemoved");
  }
  if (file.expiresAt !== null && file.expiresAt.getTime() <= Date.now()) {
    throw DomainError.notFound("errors.fileExpired");
  }
}

export interface ControlledDownloadOptions {
  readonly expectedBizType?: FileBizType;
  readonly expectedImportModule?: string;
  readonly attachment?: AttachmentTarget;
  readonly notFoundMessageKey?: ErrorMessageKey;
  /** Set `true` when an outer domain caller records its own richer Audit Log diff. */
  readonly skipAudit?: boolean;
}

export interface PurgeExpiredFilesInput {
  readonly now: Date;
  readonly exportCutoff: Date;
  readonly linkedFileIds?: readonly number[];
  readonly dryRun?: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: PurgeExpiredFilesResult) => void;
}

export interface PurgeExpiredFilesResult {
  readonly scannedFileCount: number;
  readonly skippedFileCount: number;
  readonly failedFileCount: number;
  readonly deletedObjectCount: number;
  readonly updatedFileCount: number;
}

export function createFileStorageService(options: FileStorageServiceOptions) {
  const { db, storage } = options;
  const maxUploadSizeBytes = options.maxUploadSizeBytes ?? DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES;
  const presignedUrlTtlSeconds =
    options.presignedUrlTtlSeconds ?? DEFAULT_PRESIGNED_URL_TTL_SECONDS;

  return {
    get isConfigured(): boolean {
      return storage.isConfigured;
    },
    async createPresignedUpload(
      input: CreatePresignedUploadInput,
      actor: AuthzSnapshot,
    ): Promise<PresignUploadResponseDto> {
      const validation = validateUploadFileMeta({
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        maxSizeBytes: maxUploadSizeBytes,
      });

      if (!validation.ok) {
        throw DomainError.badRequest(validation.messageKey, validation.messageParams);
      }

      if (actor.deptId === null) {
        throw DomainError.forbidden("errors.uploadDepartmentRequired");
      }

      const objectKey = generateObjectKey({
        bizType: input.bizType,
        extension: validation.extension,
      });
      const pendingExpiresAt = new Date(Date.now() + UPLOAD_TTL_MS);

      const [created] = await db
        .insert(schema.sysFiles)
        .values({
          objectKey,
          originalName: validation.normalizedFileName,
          mimeType: validation.normalizedMimeType,
          sizeBytes: input.sizeBytes,
          bizType: input.bizType,
          status: FILE_STATUSES.PENDING,
          deptId: actor.deptId,
          createdBy: actor.userId,
          expiresAt: pendingExpiresAt,
        })
        .returning();

      if (!created) {
        throw new Error("Failed to insert sys_files record");
      }

      const uploadUrl = await storage.createPresignedUploadUrl({
        key: created.objectKey,
        contentType: created.mimeType,
        expiresInSeconds: presignedUrlTtlSeconds,
      });

      recordAuditDiff({ before: null, after: toFileAuditSnapshot(created) });

      return {
        fileId: created.id,
        uploadUrl,
        method: "PUT",
        headers: {
          "Content-Type": created.mimeType,
        },
        expiresInSeconds: presignedUrlTtlSeconds,
        expiresAt: new Date(Date.now() + presignedUrlTtlSeconds * 1000).toISOString(),
      };
    },

    async confirmUpload(fileId: number, actor: AuthzSnapshot): Promise<FileItemDto> {
      const [existing] = await db
        .select()
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, fileId))
        .limit(1);

      if (!existing || isManagedBizType(existing.bizType)) {
        throw DomainError.notFound("errors.fileRecordNotFound");
      }

      if (existing.createdBy !== actor.userId && !actor.isSuperAdmin) {
        throw DomainError.forbidden("errors.confirmOwnUpload");
      }

      assertConfirmable(existing);
      if (existing.status === FILE_STATUSES.READY) {
        return toFileItemDto(existing);
      }

      const head = await storage.headObject(existing.objectKey);
      if (!head.exists) {
        throw DomainError.badRequest("errors.uploadedFileMissing");
      }

      if (head.sizeBytes <= 0 || head.sizeBytes > maxUploadSizeBytes) {
        await storage.deleteObject(existing.objectKey).catch(() => undefined);
        throw DomainError.badRequest("errors.uploadedFileSizeLimit");
      }

      if (head.sizeBytes !== existing.sizeBytes) {
        await storage.deleteObject(existing.objectKey).catch(() => undefined);
        throw DomainError.badRequest("errors.uploadedFileSizeMismatch", {
          actual: head.sizeBytes,
          expected: existing.sizeBytes,
        });
      }

      let beforeSnapshot: ReturnType<typeof toFileAuditSnapshot> | null = null;
      const updated = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysFiles)
          .where(eq(schema.sysFiles.id, fileId))
          .for("update")
          .limit(1);

        if (!locked) {
          throw DomainError.notFound("errors.fileRecordNotFound");
        }
        // The deadline can pass while RustFS verifies the object or while waiting on the row lock.
        assertConfirmable(locked);
        if (locked.status === FILE_STATUSES.READY) {
          return locked;
        }

        beforeSnapshot = toFileAuditSnapshot(locked);

        const [saved] = await tx
          .update(schema.sysFiles)
          .set({
            status: FILE_STATUSES.READY,
            sizeBytes: head.sizeBytes,
            // Confirmation verifies the bytes. Only a business save makes an attachment permanent.
            expiresAt:
              locked.bizType === FILE_BIZ_TYPES.GENERAL_ATTACHMENT ? locked.expiresAt : null,
          })
          .where(eq(schema.sysFiles.id, locked.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("errors.fileRecordNotFound");
        }
        return saved;
      });

      if (beforeSnapshot) {
        recordAuditDiff({ before: beforeSnapshot, after: toFileAuditSnapshot(updated) });
      }

      return toFileItemDto(updated);
    },

    async createControlledDownloadUrl(
      fileId: number,
      actor: AuthzSnapshot,
      downloadOptions: ControlledDownloadOptions = {},
    ): Promise<FileDownloadUrlResponseDto> {
      const { sysFiles } = schema;
      const target = downloadOptions.attachment;
      const visible = visibleAttachmentReferences(db, actor);
      // Read the lifecycle and both reference checks in one snapshot. An unreadable
      // attachment must never be treated as an unlinked historical file.
      const [result] = await db
        .select({
          file: sysFiles,
          linked: hasAttachmentReference(db),
          readable: exists(
            db
              .select({ id: visible.fileId })
              .from(visible)
              .where(
                and(
                  eq(visible.fileId, sysFiles.id),
                  target && eq(visible.entityType, target.entityType),
                  target && eq(visible.field, target.field),
                  target && eq(visible.recordNo, target.recordNo),
                ),
              ),
          ),
        })
        .from(sysFiles)
        .where(eq(sysFiles.id, fileId));
      const row = result?.file;
      // Only a business route can authorize a managed file and specify its expected purpose.
      const { expectedBizType } = downloadOptions;
      if (
        !row ||
        (expectedBizType === undefined
          ? isManagedBizType(row.bizType)
          : row.bizType !== expectedBizType) ||
        (row.bizType === FILE_BIZ_TYPES.IMPORT_ERROR_REPORT &&
          (!row.importModule ||
            row.importModule !== downloadOptions.expectedImportModule ||
            row.expiresAt === null)) ||
        (target && !result.readable)
      ) {
        throw DomainError.notFound(
          downloadOptions.notFoundMessageKey ?? "errors.fileRecordNotFound",
        );
      }

      if (row.bizType === FILE_BIZ_TYPES.GENERAL_ATTACHMENT && result.linked) {
        if (!result.readable) throw DomainError.forbidden("errors.fileOutsideDataScope");
      } else if (row.bizType === FILE_BIZ_TYPES.GENERAL_ATTACHMENT && row.expiresAt !== null) {
        if (row.createdBy !== actor.userId) {
          throw DomainError.forbidden("errors.temporaryDownloadOwnerOnly");
        }
      } else if (isManagedBizType(row.bizType)) {
        if (row.createdBy !== actor.userId) {
          throw DomainError.forbidden("errors.downloadOwnerOnly");
        }
      } else {
        const scopeFilter = buildDataScopeFilter(FILE_DATA_SCOPE_COLS, actor);
        if (scopeFilter) {
          const [scopedMatch] = await db
            .select({ id: schema.sysFiles.id })
            .from(schema.sysFiles)
            .where(withDataScope(FILE_DATA_SCOPE_COLS, actor, eq(schema.sysFiles.id, fileId)))
            .limit(1);

          if (!scopedMatch) {
            throw DomainError.forbidden("errors.fileOutsideDataScope");
          }
        }
      }

      if (row.status === FILE_STATUSES.PENDING) {
        throw DomainError.conflict("errors.fileUploadUnconfirmed");
      }

      if (
        row.status !== FILE_STATUSES.READY ||
        (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now())
      ) {
        throw DomainError.notFound("errors.fileExpired");
      }

      const downloadUrl = await storage.createPresignedDownloadUrl({
        key: row.objectKey,
        fileName: row.originalName,
        contentType: row.mimeType,
        expiresInSeconds: presignedUrlTtlSeconds,
      });

      if (!downloadOptions.skipAudit) {
        recordAuditDiff({
          before: null,
          after: {
            id: row.id,
            originalName: row.originalName,
            bizType: row.bizType,
            sizeBytes: row.sizeBytes,
          },
        });
      }

      return {
        fileId: row.id,
        fileName: row.originalName,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        downloadUrl,
        expiresInSeconds: presignedUrlTtlSeconds,
        expiresAt: new Date(Date.now() + presignedUrlTtlSeconds * 1000).toISOString(),
      };
    },

    /**
     * Server-side helper used by Export Jobs and Import error-report generators to stream a
     * managed private artifact into object storage and persist its `sys_files` record atomically.
     */
    async createManagedFileFromStream(
      input: CreateManagedFileFromStreamInput,
      link?: (tx: DatabaseTransaction, file: FileItemDto) => Promise<void>,
    ): Promise<FileItemDto> {
      const safeName = sanitizeFileName(input.originalName);
      const objectKey = generateObjectKey({
        bizType: input.bizType,
        extension: input.extension,
      });

      // Register the pending object first so retention can clean it after a process interruption.
      const [pending] = await db
        .insert(schema.sysFiles)
        .values({
          objectKey,
          originalName: safeName,
          mimeType: input.mimeType,
          sizeBytes: 0,
          bizType: input.bizType,
          status: FILE_STATUSES.PENDING,
          deptId: input.deptId,
          createdBy: input.createdBy,
        })
        .returning({ id: schema.sysFiles.id });
      if (!pending) throw new Error("Failed to reserve managed file");

      const pendingFile = and(
        eq(schema.sysFiles.id, pending.id),
        eq(schema.sysFiles.status, FILE_STATUSES.PENDING),
      );

      try {
        const sizeBytes = await uploadManagedObject(storage, {
          key: objectKey,
          body: input.body,
          contentType: input.mimeType,
        });

        const markReady = async (dbOrTx: Database | DatabaseTransaction) => {
          const [file] = await dbOrTx
            .update(schema.sysFiles)
            .set({
              status: FILE_STATUSES.READY,
              sizeBytes,
              expiresAt: input.expiresAt,
              importModule:
                input.bizType === FILE_BIZ_TYPES.IMPORT_ERROR_REPORT ? input.importModule : null,
            })
            .where(pendingFile)
            .returning();
          if (!file) throw new Error("Managed file reservation is no longer pending");
          return toFileItemDto(file);
        };
        if (!link) return await markReady(db);
        return await db.transaction(async (tx) => {
          const file = await markReady(tx);
          await link(tx, file);
          return file;
        });
      } catch (error) {
        // A failed response to COMMIT may still have published the file. Check its state before
        // deleting the object, and keep pending metadata if either backing store is unavailable.
        await db
          .transaction(async (tx) => {
            const [unpublished] = await tx
              .select({ id: schema.sysFiles.id })
              .from(schema.sysFiles)
              .where(pendingFile)
              .for("update");
            if (!unpublished) return;
            await storage.deleteObject(objectKey);
            await tx.delete(schema.sysFiles).where(pendingFile);
          })
          .catch(() => undefined);
        throw error;
      }
    },

    async purgeExpiredFiles(input: PurgeExpiredFilesInput): Promise<PurgeExpiredFilesResult> {
      input.signal?.throwIfAborted();
      const files = schema.sysFiles;
      const pendingCutoff = new Date(input.now.getTime() - UPLOAD_TTL_MS);
      const eligible = and(
        ne(files.status, FILE_STATUSES.CLEANED),
        or(
          and(
            eq(files.status, FILE_STATUSES.PENDING),
            or(
              lte(files.expiresAt, input.now),
              and(isNull(files.expiresAt), lte(files.createdAt, pendingCutoff)),
            ),
          ),
          and(
            inArray(files.bizType, [
              FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
              FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
            ]),
            lte(files.expiresAt, input.now),
          ),
          and(
            eq(files.bizType, FILE_BIZ_TYPES.EXPORT_ARTIFACT),
            or(
              lte(files.expiresAt, input.now),
              lte(files.createdAt, input.exportCutoff),
              input.linkedFileIds?.length ? inArray(files.id, [...input.linkedFileIds]) : undefined,
            ),
          ),
        ),
      );

      const progress = {
        scannedFileCount: 0,
        skippedFileCount: 0,
        failedFileCount: 0,
        deletedObjectCount: 0,
        updatedFileCount: 0,
      };
      if (input.dryRun) {
        // 用同一份只读快照统计候选和仍有引用的文件，避免并发解绑使两个计数不一致。
        const [counts] = await db
          .select({
            scannedFileCount: count(),
            skippedFileCount: sql`count(*) filter (where ${hasAttachmentReference(db)})`.mapWith(
              Number,
            ),
          })
          .from(files)
          .where(eligible);
        Object.assign(progress, counts);
        input.onProgress?.(progress);
        return progress;
      }

      // Visit each candidate once per run, even if the object store rejects its deletion.
      let lastId = 0;
      while (true) {
        input.signal?.throwIfAborted();
        const candidates = await db
          .select({ id: files.id })
          .from(files)
          .where(and(eligible, gt(files.id, lastId)))
          .orderBy(files.id)
          .limit(DELETE_OBJECTS_BATCH_SIZE);
        if (candidates.length === 0) break;
        progress.scannedFileCount += candidates.length;
        input.onProgress?.(progress);
        const deletedBefore = progress.deletedObjectCount;
        const batch = await db.transaction(async (tx) => {
          // Recheck eligibility under the same row lock as confirmation and business saves.
          // Hold it through deletion so a file cannot become permanent during the S3 call.
          const locked = await tx
            .select({ id: files.id, objectKey: files.objectKey })
            .from(files)
            .where(
              and(
                eligible,
                not(hasAttachmentReference(tx)),
                inArray(
                  files.id,
                  candidates.map(({ id }) => id),
                ),
              ),
            )
            .orderBy(files.id)
            .for("update", { skipLocked: true });
          input.signal?.throwIfAborted();
          if (!locked.length) return { attempted: 0, updated: 0 };
          const { confirmedKeys, deletedCount } = await storage.deleteObjects(
            locked.map(({ objectKey }) => objectKey),
            input.signal,
            (deletedCount) => {
              progress.deletedObjectCount = deletedBefore + deletedCount;
              input.onProgress?.(progress);
            },
          );
          progress.deletedObjectCount = deletedBefore + deletedCount;
          const cleanedIds = locked
            .filter(({ objectKey }) => confirmedKeys.has(objectKey))
            .map(({ id }) => id);
          // Persist confirmed outcomes even if the deadline elapsed during the S3 request.
          if (cleanedIds.length) {
            await tx
              .update(files)
              .set({ status: FILE_STATUSES.CLEANED })
              .where(inArray(files.id, cleanedIds));
          }
          return { attempted: locked.length, updated: cleanedIds.length };
        });
        progress.skippedFileCount += candidates.length - batch.attempted;
        progress.updatedFileCount += batch.updated;
        progress.failedFileCount += batch.attempted - batch.updated;
        input.onProgress?.(progress);
        if (candidates.length < DELETE_OBJECTS_BATCH_SIZE) break;
        lastId = candidates.at(-1)!.id;
      }
      return progress;
    },
  };
}

export type FileStorageService = ReturnType<typeof createFileStorageService>;
