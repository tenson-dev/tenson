import type { Readable } from "node:stream";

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
import { and, eq, inArray, isNotNull, lte, ne, or } from "drizzle-orm";

import { DomainError, type ErrorMessageKey } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import { generateObjectKey, type ObjectStorageClient } from "./s3";
import type { FileDownloadUrlResponseDto, FileItemDto, PresignUploadResponseDto } from "./schema";

const PENDING_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export interface CreatePresignedUploadInput {
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly bizType: ClientUploadFileBizType;
}

export interface CreateManagedFileFromStreamInput {
  readonly originalName: string;
  readonly mimeType: string;
  readonly extension: string;
  readonly bizType: FileBizType;
  readonly deptId: number;
  readonly createdBy: string;
  readonly expiresAt: Date | null;
  readonly body: Readable | Uint8Array | Buffer;
}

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

function isOwnerOnlyBizType(bizType: FileBizType): boolean {
  return (
    bizType === FILE_BIZ_TYPES.EXPORT_ARTIFACT || bizType === FILE_BIZ_TYPES.IMPORT_ERROR_REPORT
  );
}

export interface ControlledDownloadOptions {
  readonly expectedBizType?: FileBizType;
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
      const pendingExpiresAt = new Date(Date.now() + PENDING_UPLOAD_TTL_MS);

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

      if (!existing || isOwnerOnlyBizType(existing.bizType)) {
        throw DomainError.notFound("errors.fileRecordNotFound");
      }

      if (existing.createdBy !== actor.userId && !actor.isSuperAdmin) {
        throw DomainError.forbidden("errors.confirmOwnUpload");
      }

      if (existing.status === FILE_STATUSES.READY) {
        return toFileItemDto(existing);
      }

      if (existing.status === FILE_STATUSES.CLEANED) {
        throw DomainError.conflict("errors.uploadRecordRemoved");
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
        if (locked.status === FILE_STATUSES.READY) {
          return locked;
        }
        if (locked.status === FILE_STATUSES.CLEANED) {
          throw DomainError.conflict("errors.uploadRecordRemoved");
        }

        beforeSnapshot = toFileAuditSnapshot(locked);

        const [saved] = await tx
          .update(schema.sysFiles)
          .set({
            status: FILE_STATUSES.READY,
            sizeBytes: head.sizeBytes,
            expiresAt: null,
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
      const [row] = await db
        .select()
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, fileId))
        .limit(1);

      if (
        !row ||
        (downloadOptions.expectedBizType !== undefined &&
          row.bizType !== downloadOptions.expectedBizType)
      ) {
        throw DomainError.notFound(
          downloadOptions.notFoundMessageKey ?? "errors.fileRecordNotFound",
        );
      }

      if (isOwnerOnlyBizType(row.bizType)) {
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
        row.status === FILE_STATUSES.CLEANED ||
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
        await storage.uploadStream({
          key: objectKey,
          body: input.body,
          contentType: input.mimeType,
        });
        const head = await storage.headObject(objectKey);
        if (!head.exists) throw new Error("Managed file upload is missing");

        const markReady = async (dbOrTx: Database | DatabaseTransaction) => {
          const [file] = await dbOrTx
            .update(schema.sysFiles)
            .set({
              status: FILE_STATUSES.READY,
              sizeBytes: head.sizeBytes,
              expiresAt: input.expiresAt,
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

    /**
     * Sole owner of `sys_files` expiration & stale-pending purge (never touches permanent ready
     * attachments where `expires_at IS NULL` and `biz_type` is not an export artifact).
     */
    async purgeExpiredFiles(input: PurgeExpiredFilesInput): Promise<PurgeExpiredFilesResult> {
      input.signal?.throwIfAborted();
      const pendingCutoff = new Date(input.now.getTime() - PENDING_UPLOAD_TTL_MS);
      const conditions = [
        and(isNotNull(schema.sysFiles.expiresAt), lte(schema.sysFiles.expiresAt, input.now)),
        and(
          eq(schema.sysFiles.bizType, FILE_BIZ_TYPES.EXPORT_ARTIFACT),
          lte(schema.sysFiles.createdAt, input.exportCutoff),
        ),
        and(
          eq(schema.sysFiles.status, FILE_STATUSES.PENDING),
          lte(schema.sysFiles.createdAt, pendingCutoff),
        ),
      ];

      if (input.linkedFileIds && input.linkedFileIds.length > 0) {
        conditions.push(inArray(schema.sysFiles.id, [...input.linkedFileIds]));
      }

      const expiredFiles = await db
        .select({
          id: schema.sysFiles.id,
          objectKey: schema.sysFiles.objectKey,
        })
        .from(schema.sysFiles)
        .where(and(ne(schema.sysFiles.status, FILE_STATUSES.CLEANED), or(...conditions)));

      const progress = {
        scannedFileCount: expiredFiles.length,
        deletedObjectCount: 0,
        updatedFileCount: 0,
      };
      input.onProgress?.(progress);
      input.signal?.throwIfAborted();
      if (input.dryRun) return progress;

      const uniqueObjectKeys = Array.from(new Set(expiredFiles.map((file) => file.objectKey)));
      if (uniqueObjectKeys.length > 0) {
        progress.deletedObjectCount = await storage.deleteObjects(
          uniqueObjectKeys,
          input.signal,
          (deletedCount) => {
            progress.deletedObjectCount = deletedCount;
            input.onProgress?.(progress);
          },
        );
      }

      // Finish the DB transition once object deletion succeeds, even if the deadline just elapsed.
      if (expiredFiles.length > 0) {
        const updated = await db
          .update(schema.sysFiles)
          .set({ status: FILE_STATUSES.CLEANED })
          .where(
            and(
              inArray(
                schema.sysFiles.id,
                expiredFiles.map((file) => file.id),
              ),
              ne(schema.sysFiles.status, FILE_STATUSES.CLEANED),
            ),
          )
          .returning({ id: schema.sysFiles.id });
        progress.updatedFileCount = updated.length;
      }

      input.onProgress?.(progress);
      return progress;
    },
  };
}

export type FileStorageService = ReturnType<typeof createFileStorageService>;
