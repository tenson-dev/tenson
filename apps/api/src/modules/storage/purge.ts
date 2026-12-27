import { type Database, schema } from "@tenson/db";
import { FILE_BIZ_TYPES, FILE_STATUSES } from "@tenson/shared";
import { and, count, eq, gt, inArray, isNotNull, isNull, lte, ne, not, or, sql } from "drizzle-orm";

import { logger } from "../../lib/infra/observability";
import { hasAttachmentReference } from "../attachments/references";
import type { StorageExtensions } from "./extensions";
import { DELETE_OBJECTS_BATCH_SIZE, type ObjectStorageClient } from "./transport/s3";
import { type DraftBizType, UPLOAD_TTL_MS } from "./uploads";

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

export async function purgeExpiredFiles(
  db: Database,
  storage: ObjectStorageClient,
  { drafts, resources }: StorageExtensions,
  input: PurgeExpiredFilesInput,
): Promise<PurgeExpiredFilesResult> {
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
          ...(Object.keys(drafts) as DraftBizType[]),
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

  for (const resource of resources) await resource.purge(db, storage, input.now, input.signal);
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
    const last = candidates.at(-1);
    if (!last) break;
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
            ...resources.map((resource) => not(resource.blocksCleanup(tx))),
          ),
        )
        .returning({ id: files.id, objectKey: files.objectKey, bizType: files.bizType });
      if (retired.length) {
        for (const resource of resources) await resource.onRetire(tx, retired);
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
              and(inArray(files.id, cleanedIds), eq(files.status, FILE_STATUSES.PENDING_CLEANUP)),
            )
            .returning({ id: files.id });
          progress.updatedFileCount += updated.length;
        }
      }
    }
    input.onProgress?.(progress);
    if (candidates.length < DELETE_OBJECTS_BATCH_SIZE) break;
    lastId = last.id;
  }
  return progress;
}
