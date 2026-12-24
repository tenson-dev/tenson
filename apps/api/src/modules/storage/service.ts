import { Readable } from "node:stream";

import {
  buildDataScopeFilter,
  type Database,
  type DbSelectable,
  FILE_DATA_SCOPE_COLS,
  schema,
  withDataScope,
} from "@tenson/db";
import {
  type AuthzSnapshot,
  CLIENT_UPLOAD_FILE_BIZ_TYPE_VALUES,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  DEFAULT_PRESIGNED_URL_TTL_SECONDS,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  type FileBizType,
  filePreviewKind,
  hasPermissions,
  PERMISSIONS,
  sanitizeFileName,
  validateUploadFileMeta,
} from "@tenson/shared";
import {
  and,
  count,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  not,
  or,
  sql,
} from "drizzle-orm";

import { DomainError, type ErrorMessageKey } from "../../lib/errors";
import { logger } from "../../lib/observability";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  type AttachmentTarget,
  hasAttachmentReference,
  visibleAttachmentReferences,
} from "../attachments/references";
import type { DatabaseTransaction } from "../authz/service";
import type { SettingsReader } from "../settings/reader";
import { agentDraftFilter, type AgentDraftScope } from "./agent-draft";
import { matchesUploadContent, uploadLimits } from "./content";
import { hasDerivatives, purgeDerivatives } from "./derivatives";
import { probeReleasedDraft, needsProbe } from "./probes";
import { assertStorageHasCapacity } from "./quota";
import {
  DELETE_OBJECTS_BATCH_SIZE,
  generateObjectKey,
  type HeadObjectResult,
  type ObjectStorageClient,
  type UploadStreamRequest,
} from "./s3";
import type {
  FileDownloadUrlResponseDto,
  FileItemDto,
  PresignUploadBody,
  PresignUploadResponseDto,
} from "./schema";

// Chat drafts retain the original upload deadline until first use (ADR-0016).
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

// Both immediate confirmation and a clean scan start the same source-based retention policy.
export function releasedUploadState(file: Pick<schema.FileRow, "bizType" | "expiresAt">) {
  return {
    status: FILE_STATUSES.READY,
    expiresAt: file.bizType === FILE_BIZ_TYPES.STANDALONE ? null : file.expiresAt,
  };
}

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

export type CreatePresignedUploadInput =
  | Readonly<PresignUploadBody>
  | Readonly<
      Omit<PresignUploadBody, "bizType"> & {
        bizType: typeof FILE_BIZ_TYPES.AGENT_ATTACHMENT;
        draft: AgentDraftScope;
      }
    >;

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
  | { readonly bizType: typeof FILE_BIZ_TYPES.IMPORT_SOURCE; readonly importModule: string }
);

export interface FileStorageServiceOptions {
  readonly db: Database;
  readonly storage: ObjectStorageClient;
  readonly settings: SettingsReader;
  readonly scanUploads?: boolean;
  readonly enableDemoModules?: boolean;
  readonly maxUploadSizeBytes?: number;
  readonly presignedUrlTtlSeconds?: number;
}

function fileMetadata(row: schema.FileRow) {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    bizType: row.bizType,
    status: row.status,
    deptId: row.deptId,
    createdBy: row.createdBy,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

function uploadAuditMetadata(file: schema.FileRow) {
  if (file.bizType !== FILE_BIZ_TYPES.AGENT_ATTACHMENT) return fileMetadata(file);
  // A private filename can itself contain sensitive text. Only the owner sees it in the UI.
  const { id, bizType, sizeBytes, status } = file;
  return { id, bizType, sizeBytes, status };
}

function toFileItemDto(row: schema.FileRow): FileItemDto {
  return { ...fileMetadata(row), createdAt: row.createdAt.toISOString() };
}

function isClientUpload(bizType: FileBizType) {
  return CLIENT_UPLOAD_FILE_BIZ_TYPE_VALUES.some((type) => type === bizType);
}

function isExcelArtifact(bizType: FileBizType): boolean {
  return (
    bizType === FILE_BIZ_TYPES.EXPORT_ARTIFACT ||
    bizType === FILE_BIZ_TYPES.IMPORT_ERROR_REPORT ||
    bizType === FILE_BIZ_TYPES.IMPORT_SOURCE
  );
}

// All upload routes require upload permission. Only standalone uploads also need
// access to file management, including on a retried confirmation.
function requireUploadAccess(bizType: FileBizType, actor: AuthzSnapshot) {
  if (
    bizType === FILE_BIZ_TYPES.STANDALONE &&
    !hasPermissions(actor.permissions, actor.isSuperAdmin, PERMISSIONS.SYSTEM_FILE_LIST)
  ) {
    throw DomainError.forbidden("errors.forbidden");
  }
}

function hasFileExpired(file: schema.FileRow) {
  // A confirmed standalone file has no TTL. A deadline on it is a deletion
  // request and must take effect even if this server's clock is behind.
  return (
    file.expiresAt !== null &&
    ((file.bizType === FILE_BIZ_TYPES.STANDALONE && file.status === FILE_STATUSES.READY) ||
      file.expiresAt.getTime() <= Date.now())
  );
}

function assertConfirmable(file: schema.FileRow) {
  if (file.status === FILE_STATUSES.QUARANTINED) {
    throw DomainError.conflict("errors.uploadQuarantined");
  }
  if (file.status === FILE_STATUSES.CLEANED || file.status === FILE_STATUSES.PENDING_CLEANUP) {
    throw DomainError.conflict("errors.uploadRecordRemoved");
  }
  if (hasFileExpired(file)) {
    throw DomainError.notFound("errors.fileExpired");
  }
}

function uploadedObjectError(
  file: schema.FileRow,
  head: Extract<HeadObjectResult, { exists: true }>,
  maxUploadSizeBytes: number,
) {
  if (head.sizeBytes <= 0 || head.sizeBytes > maxUploadSizeBytes) {
    return DomainError.badRequest("errors.uploadedFileSizeLimit");
  }
  if (head.sizeBytes !== file.sizeBytes) {
    return DomainError.badRequest("errors.uploadedFileSizeMismatch", {
      actual: head.sizeBytes,
      expected: file.sizeBytes,
    });
  }
  if (head.contentType !== file.mimeType) {
    return DomainError.badRequest("errors.uploadedFileTypeMismatch");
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

type FileReadOptions = ControlledDownloadOptions & { readonly preview?: boolean };

async function readDownloadFile(
  db: DbSelectable,
  fileId: number,
  actor: AuthzSnapshot,
  downloadOptions: FileReadOptions,
  enableDemoModules: boolean,
) {
  const { sysFiles } = schema;
  const target = downloadOptions.attachment;
  const visible = visibleAttachmentReferences(db, actor, enableDemoModules);
  // Read the lifecycle and both reference checks in one snapshot. An unreadable
  // attachment must never inherit the permissions of a standalone file.
  const [result] = await db
    .select({
      file: sysFiles,
      inScope: buildDataScopeFilter(FILE_DATA_SCOPE_COLS, actor) ?? sql<boolean>`true`,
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
  // Only a business route can authorize an Excel artifact and specify its expected purpose.
  const { expectedBizType } = downloadOptions;
  if (
    !row ||
    (expectedBizType === undefined
      ? !isClientUpload(row.bizType)
      : row.bizType !== expectedBizType) ||
    (row.bizType === FILE_BIZ_TYPES.IMPORT_ERROR_REPORT &&
      (!row.importModule ||
        row.importModule !== downloadOptions.expectedImportModule ||
        row.expiresAt === null)) ||
    (target && (!result.readable || !isClientUpload(row.bizType)))
  ) {
    throw DomainError.notFound(downloadOptions.notFoundMessageKey ?? "errors.fileRecordNotFound");
  }

  if (row.bizType === FILE_BIZ_TYPES.GENERAL_ATTACHMENT && result.linked) {
    if (!result.readable) throw DomainError.forbidden("errors.fileOutsideDataScope");
  } else if (row.bizType === FILE_BIZ_TYPES.GENERAL_ATTACHMENT) {
    // Clearing the temporary deadline is only valid when a business record owns the file.
    if (row.expiresAt === null) throw DomainError.notFound("errors.fileRecordNotFound");
    if (row.createdBy !== actor.userId) {
      throw DomainError.forbidden("errors.temporaryDownloadOwnerOnly");
    }
  } else if (isExcelArtifact(row.bizType)) {
    if (row.createdBy !== actor.userId) {
      throw DomainError.forbidden("errors.downloadOwnerOnly");
    }
  } else if (!result.inScope) {
    throw DomainError.forbidden("errors.fileOutsideDataScope");
  }

  if (row.status === FILE_STATUSES.PENDING_SCAN) {
    throw DomainError.conflict("errors.uploadScanPending");
  }
  if (row.status === FILE_STATUSES.PENDING) {
    throw DomainError.conflict("errors.fileUploadUnconfirmed");
  }

  if (row.status !== FILE_STATUSES.READY || hasFileExpired(row)) {
    throw DomainError.notFound("errors.fileExpired");
  }
  // File management exposes only standalone originals and readable, linked business attachments.
  // A temporary upload can still be downloaded by its owner but has no managed preview.
  if (
    downloadOptions.preview &&
    (!filePreviewKind(row.mimeType) ||
      (row.bizType !== FILE_BIZ_TYPES.STANDALONE &&
        !(row.bizType === FILE_BIZ_TYPES.GENERAL_ATTACHMENT && result.readable)))
  ) {
    throw DomainError.notFound("errors.fileRecordNotFound");
  }
  return row;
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
  const { db, storage, settings } = options;
  const enableDemoModules = Boolean(options.enableDemoModules);
  const maxUploadSizeBytes = options.maxUploadSizeBytes ?? DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES;
  const presignedUrlTtlSeconds =
    options.presignedUrlTtlSeconds ?? DEFAULT_PRESIGNED_URL_TTL_SECONDS;

  async function readUpload(fileId: number, actor: AuthzSnapshot, draft?: AgentDraftScope) {
    const [existing] = await db
      .select()
      .from(schema.sysFiles)
      .where(and(eq(schema.sysFiles.id, fileId), draft && agentDraftFilter(db, actor, draft)))
      .limit(1);

    if (draft && !existing) throw DomainError.forbidden("errors.attachmentUnavailable");
    if (!existing || (!draft && !isClientUpload(existing.bizType))) {
      throw DomainError.notFound("errors.fileRecordNotFound");
    }

    requireUploadAccess(existing.bizType, actor);
    if (existing.createdBy !== actor.userId && !actor.isSuperAdmin) {
      throw DomainError.forbidden("errors.confirmOwnUpload");
    }

    assertConfirmable(existing);
    return existing;
  }

  async function signFile(
    fileId: number,
    actor: AuthzSnapshot,
    downloadOptions: FileReadOptions,
  ): Promise<FileDownloadUrlResponseDto> {
    const target = downloadOptions.attachment;
    const sign = (row: schema.FileRow) =>
      storage.createPresignedDownloadUrl({
        key: row.objectKey,
        fileName: row.originalName,
        contentType: row.mimeType,
        expiresInSeconds: presignedUrlTtlSeconds,
      });
    const candidate = await readDownloadFile(db, fileId, actor, downloadOptions, enableDemoModules);
    const { row, downloadUrl } =
      candidate.bizType === FILE_BIZ_TYPES.STANDALONE
        ? await db.transaction(async (tx) => {
            // Deletion takes FOR UPDATE. Recheck scope and references in a fresh
            // snapshot after waiting, then hold the shared lock through signing.
            await tx
              .select({ id: schema.sysFiles.id })
              .from(schema.sysFiles)
              .where(eq(schema.sysFiles.id, fileId))
              .for("key share");
            const row = await readDownloadFile(
              tx,
              fileId,
              actor,
              downloadOptions,
              enableDemoModules,
            );
            return { row, downloadUrl: await sign(row) };
          })
        : { row: candidate, downloadUrl: await sign(candidate) };

    if (!downloadOptions.skipAudit) {
      recordAuditDiff({
        before: null,
        after: {
          id: row.id,
          originalName: row.originalName,
          bizType: row.bizType,
          sizeBytes: row.sizeBytes,
          ...(target && { attachment: target }),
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
  }

  async function reserveUpload(input: CreatePresignedUploadInput, actor: AuthzSnapshot) {
    requireUploadAccess(input.bizType, actor);
    const validation = validateUploadFileMeta({
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      ...uploadLimits(input.bizType, maxUploadSizeBytes),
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

    const reservation = {
      objectKey,
      originalName: validation.normalizedFileName,
      mimeType: validation.normalizedMimeType,
      sizeBytes: input.sizeBytes,
      bizType: input.bizType,
      status: FILE_STATUSES.PENDING,
      deptId: actor.deptId,
      createdBy: actor.userId,
      expiresAt: pendingExpiresAt,
    };
    // The quota lock covers both the reservation and its credential boundary.
    return db.transaction(async (tx) => {
      await assertStorageHasCapacity(tx, settings, input.sizeBytes, { lock: true });
      const [file] = await tx.insert(schema.sysFiles).values(reservation).returning();
      if (!file) throw new Error("Failed to insert sys_files record");
      if (input.bizType === FILE_BIZ_TYPES.AGENT_ATTACHMENT) {
        await tx.insert(schema.agentAttachmentDrafts).values({ ...input.draft, fileId: file.id });
      }
      return file;
    });
  }
  return {
    // Server-produced attachments have no public PUT URL. The reservation keeps
    // the same cleanup deadline, quota accounting and scan policy as a chat upload.
    async storeAgentDraft(
      input: Extract<CreatePresignedUploadInput, { draft: AgentDraftScope }>,
      actor: AuthzSnapshot,
      body: Uint8Array,
      signal: AbortSignal,
    ) {
      const created = await reserveUpload(input, actor);
      await storage.putObject({
        key: created.objectKey,
        contentType: created.mimeType,
        body,
        signal,
      });
      return this.confirmUpload(created.id, actor, input.draft);
    },
    get isConfigured(): boolean {
      return storage.isConfigured;
    },
    get maxUploadSizeBytes() {
      return maxUploadSizeBytes;
    },
    async createPresignedUpload(
      input: CreatePresignedUploadInput,
      actor: AuthzSnapshot,
    ): Promise<PresignUploadResponseDto> {
      const created = await reserveUpload(input, actor);
      const uploadUrl = await storage.createPresignedUploadUrl({
        key: created.objectKey,
        contentType: created.mimeType,
        contentLength: created.sizeBytes,
        expiresInSeconds: presignedUrlTtlSeconds,
      });

      recordAuditDiff({ before: null, after: uploadAuditMetadata(created) });

      return {
        fileId: created.id,
        uploadUrl,
        method: "PUT",
        headers: {
          "Content-Type": created.mimeType,
          "If-None-Match": "*",
        },
        expiresInSeconds: presignedUrlTtlSeconds,
        expiresAt: new Date(Date.now() + presignedUrlTtlSeconds * 1000).toISOString(),
      };
    },

    async getUploadStatus(
      fileId: number,
      actor: AuthzSnapshot,
      draft?: AgentDraftScope,
    ): Promise<FileItemDto> {
      return toFileItemDto(await readUpload(fileId, actor, draft));
    },

    async confirmUpload(
      fileId: number,
      actor: AuthzSnapshot,
      draft?: AgentDraftScope,
    ): Promise<FileItemDto> {
      const existing = await readUpload(fileId, actor, draft);
      if (existing.status !== FILE_STATUSES.PENDING) {
        if (draft && existing.status === FILE_STATUSES.READY && needsProbe(existing.mimeType)) {
          // An explicit retry only requeues failed inspections. Never issue a
          // second upload or resurrect an expired or already bound draft.
          await db.transaction(async (tx) => {
            const files = schema.sysFiles;
            const [current] = await tx
              .select()
              .from(files)
              .where(and(eq(files.id, fileId), agentDraftFilter(tx, actor, draft)))
              .for("share");
            if (!current) throw DomainError.forbidden("errors.attachmentUnavailable");
            assertConfirmable(current);
            await probeReleasedDraft(tx, current);
          });
        }
        return toFileItemDto(existing);
      }

      const head = await storage.headObject(existing.objectKey);
      if (!head.exists) {
        throw DomainError.badRequest("errors.uploadedFileMissing");
      }

      const error =
        uploadedObjectError(existing, head, maxUploadSizeBytes) ??
        ((await matchesUploadContent(storage, existing, maxUploadSizeBytes))
          ? undefined
          : DomainError.badRequest("errors.uploadedFileTypeMismatch"));
      if (error) {
        // Retire the reservation before cleanup so confirmation cannot publish a rejected object.
        const [retired] = await db
          .update(schema.sysFiles)
          .set({ status: FILE_STATUSES.PENDING_CLEANUP, expiresAt: new Date() })
          .where(
            and(eq(schema.sysFiles.id, fileId), eq(schema.sysFiles.status, FILE_STATUSES.PENDING)),
          )
          .returning();
        if (retired) {
          recordAuditDiff({
            before: uploadAuditMetadata(existing),
            after: uploadAuditMetadata(retired),
          });
        }
        throw error;
      }

      const { before, updated } = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysFiles)
          .where(and(eq(schema.sysFiles.id, fileId), draft && agentDraftFilter(tx, actor, draft)))
          .for("update")
          .limit(1);

        if (draft && !locked) throw DomainError.forbidden("errors.attachmentUnavailable");
        if (!locked) {
          throw DomainError.notFound("errors.fileRecordNotFound");
        }
        // The deadline can pass while RustFS verifies the object or while waiting on the row lock.
        assertConfirmable(locked);
        if (locked.status !== FILE_STATUSES.PENDING) {
          return { before: null, updated: locked };
        }

        // The unexpired reservation already occupies the verified object size.
        await assertStorageHasCapacity(tx, settings, 0, { lock: true });
        // The global capacity lock may have taken us past the confirmation deadline.
        assertConfirmable(locked);
        const [saved] = await tx
          .update(schema.sysFiles)
          // Awaiting a verdict preserves the upload deadline for both sources.
          .set({
            ...(options.scanUploads
              ? { status: FILE_STATUSES.PENDING_SCAN }
              : releasedUploadState(locked)),
          })
          .where(eq(schema.sysFiles.id, locked.id))
          .returning();

        if (!saved) {
          throw DomainError.notFound("errors.fileRecordNotFound");
        }
        await probeReleasedDraft(tx, saved);
        return { before: uploadAuditMetadata(locked), updated: saved };
      });

      if (before) {
        recordAuditDiff({ before, after: uploadAuditMetadata(updated) });
      }

      return toFileItemDto(updated);
    },

    async deleteStandaloneFile(fileId: number, actor: AuthzSnapshot) {
      const files = schema.sysFiles;
      const diff = await db.transaction(async (tx) => {
        const [file] = await tx
          .select()
          .from(files)
          .where(
            withDataScope(
              FILE_DATA_SCOPE_COLS,
              actor,
              eq(files.id, fileId),
              eq(files.bizType, FILE_BIZ_TYPES.STANDALONE),
              eq(files.status, FILE_STATUSES.READY),
              isNull(files.expiresAt),
            ),
          )
          .for("update");
        if (!file) throw DomainError.notFound("errors.fileRecordNotFound");

        // A save can commit a new reference while this request waits on the file.
        // Check all references in a fresh statement after locking the file.
        const [retired] = await tx
          .update(files)
          .set({ expiresAt: new Date() })
          .where(and(eq(files.id, fileId), not(hasAttachmentReference(tx))))
          .returning();
        if (!retired) throw DomainError.conflict("errors.fileInUse");
        return { before: fileMetadata(file), after: fileMetadata(retired) };
      });
      recordAuditDiff(diff);
      return { id: fileId };
    },

    createControlledDownloadUrl(
      fileId: number,
      actor: AuthzSnapshot,
      options: ControlledDownloadOptions = {},
    ) {
      return signFile(fileId, actor, options);
    },
    async createControlledPreviewUrl(
      fileId: number,
      actor: AuthzSnapshot,
      attachment?: AttachmentTarget,
    ) {
      const { downloadUrl } = await signFile(fileId, actor, { preview: true, attachment });
      return { previewUrl: downloadUrl };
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
                input.bizType === FILE_BIZ_TYPES.IMPORT_ERROR_REPORT ||
                input.bizType === FILE_BIZ_TYPES.IMPORT_SOURCE
                  ? input.importModule
                  : null,
            })
            .where(pendingFile)
            .returning();
          if (!file) throw new Error("Managed file reservation is no longer pending");
          return toFileItemDto(file);
        };
        return await db.transaction(async (tx) => {
          await assertStorageHasCapacity(tx, settings, sizeBytes, { lock: true });
          const file = await markReady(tx);
          if (link) await link(tx, file);
          return file;
        });
      } catch (error) {
        // Wait for an uncertain COMMIT to settle before compensating. Each attempt owns a
        // distinct reservation, so no publisher can reuse it after this statement releases the lock.
        try {
          const [unpublished] = await db
            .select({ id: schema.sysFiles.id })
            .from(schema.sysFiles)
            .where(pendingFile)
            .for("update");
          if (unpublished) {
            await storage.deleteObject(objectKey);
            await db.delete(schema.sysFiles).where(pendingFile);
          }
        } catch (err) {
          logger.error(
            { scope: "storage:cleanup", err, fileId: pending.id, failedFileCount: 1 },
            "Managed file compensation failed",
          );
        }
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
          inArray(files.status, [FILE_STATUSES.PENDING_CLEANUP, FILE_STATUSES.QUARANTINED]),
          and(
            inArray(files.status, [FILE_STATUSES.PENDING, FILE_STATUSES.PENDING_SCAN]),
            or(
              lte(files.expiresAt, input.now),
              and(isNull(files.expiresAt), lte(files.createdAt, pendingCutoff)),
            ),
          ),
          and(
            eq(files.bizType, FILE_BIZ_TYPES.STANDALONE),
            eq(files.status, FILE_STATUSES.READY),
            isNotNull(files.expiresAt),
          ),
          and(
            inArray(files.bizType, [
              FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
              FILE_BIZ_TYPES.AGENT_ATTACHMENT,
              FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
              FILE_BIZ_TYPES.IMPORT_SOURCE,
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

      await purgeDerivatives(db, storage, input.now, input.signal);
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
        const batch = await db.transaction(async (tx) => {
          // Serialize retirement with business saves in file ID order. Once committed,
          // only READY files can be referenced, so the S3 request needs no row locks.
          const lockedIds = await tx
            .select({ id: files.id })
            .from(files)
            .where(
              and(
                eligible,
                inArray(
                  files.id,
                  candidates.map(({ id }) => id),
                ),
              ),
            )
            .orderBy(files.id)
            .for("update", { skipLocked: true });
          if (!lockedIds.length) return [];
          input.signal?.throwIfAborted();
          // A reference may commit while acquiring the locks. Recheck in a fresh snapshot.
          const retired = await tx
            .update(files)
            .set({ status: FILE_STATUSES.PENDING_CLEANUP })
            .where(
              and(
                inArray(
                  files.id,
                  lockedIds.map(({ id }) => id),
                ),
                not(hasAttachmentReference(tx)),
                not(hasDerivatives(tx)),
              ),
            )
            .returning({ id: files.id, objectKey: files.objectKey, bizType: files.bizType });
          if (retired.length) {
            const probes = schema.agentAttachmentProbes;
            await tx.delete(probes).where(
              inArray(
                probes.fileId,
                retired.map(({ id }) => id),
              ),
            );
          }
          const draftIds = retired
            .filter((file) => file.bizType === FILE_BIZ_TYPES.AGENT_ATTACHMENT)
            .map(({ id }) => id);
          if (draftIds.length) {
            const drafts = schema.agentAttachmentDrafts;
            await tx.delete(drafts).where(inArray(drafts.fileId, draftIds));
          }
          return retired;
        });
        progress.skippedFileCount += candidates.length - batch.length;
        if (batch.length) {
          const deletedBefore = progress.deletedObjectCount;
          let result;
          try {
            result = await storage.deleteObjects(
              batch.map(({ objectKey }) => objectKey),
              input.signal,
              (deletedCount) => {
                progress.deletedObjectCount = deletedBefore + deletedCount;
                input.onProgress?.(progress);
              },
            );
          } catch (err) {
            progress.failedFileCount += batch.length;
            input.onProgress?.(progress);
            logger.error(
              { scope: "storage:cleanup", err, failedFileCount: batch.length },
              "S3 batch deletion failed",
            );
            input.signal?.throwIfAborted();
          }
          if (result) {
            progress.deletedObjectCount = deletedBefore + result.deletedCount;
            const cleanedIds = batch
              .filter(({ objectKey }) => result.confirmedKeys.has(objectKey))
              .map(({ id }) => id);
            const failedFileCount = batch.length - cleanedIds.length;
            if (failedFileCount) {
              logger.error(
                { scope: "storage:cleanup", failedFileCount, batchSize: batch.length },
                "S3 did not confirm every object deletion",
              );
              progress.failedFileCount += failedFileCount;
            }
            // Persist confirmed outcomes even if the deadline elapsed during the S3 request.
            if (cleanedIds.length) {
              const updated = await db
                .update(files)
                .set({ status: FILE_STATUSES.CLEANED })
                .where(
                  and(
                    inArray(files.id, cleanedIds),
                    eq(files.status, FILE_STATUSES.PENDING_CLEANUP),
                  ),
                )
                .returning({ id: files.id });
              progress.updatedFileCount += updated.length;
            }
          }
        }
        input.onProgress?.(progress);
        if (candidates.length < DELETE_OBJECTS_BATCH_SIZE) break;
        lastId = candidates.at(-1)!.id;
      }
      return progress;
    },
  };
}

export type FileStorageService = ReturnType<typeof createFileStorageService>;
