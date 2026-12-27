import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import { type Database, type FieldCryptoKeyRing, schema } from "@tenson/db";
import {
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  IMPORT_JOB_STATUSES,
  type ImportRowError,
  REALTIME_EVENT_TYPES,
} from "@tenson/shared";
import { UnrecoverableError, Worker } from "bullmq";
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError, localizeError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  wrapManagedWorker,
} from "../../lib/infra/bullmq";
import { logger } from "../../lib/infra/observability";
import type { AuthzService } from "../authz/service";
import { createConfigValues } from "../configs/values";
import type { RealtimeEventHub } from "../events/hub";
import {
  ExcelImportError,
  type FailedImportRowRecord,
  iterateExcelRowBatchesFromFile,
  loadExcelDictTranslatorFromDb,
} from "../excel";
import { createSettingsReader, type SettingsReader } from "../settings/reader";
import type { FileStorageService, ObjectStorageClient } from "../storage";
import {
  availablePolicies,
  buildHeaderAliases,
  createImportValidator,
  MAX_INLINE_ERRORS,
  requiredImportHeaders,
  uploadImportErrorReport,
} from "./engine";
import type { ImportJobQueuePayload } from "./queue";
import type { AnyImportDefinition, ImportBatch, ImportRuntime } from "./service";

const DEFAULT_ASYNC_IMPORT_BATCH_SIZE = 200;

interface AsyncBatchChannel<T> {
  push: (batch: readonly T[]) => void;
  close: () => void;
  fail: (error: unknown) => void;
  iterable: AsyncIterable<readonly T[]>;
}

function createAsyncBatchChannel<T>(): AsyncBatchChannel<T> {
  const queue: Array<readonly T[]> = [];
  let closed = false;
  let failure: unknown = null;
  let hasFailure = false;
  let waiter: {
    resolve: (result: IteratorResult<readonly T[]>) => void;
    reject: (error: unknown) => void;
  } | null = null;

  return {
    push(batch) {
      if (closed || hasFailure || batch.length === 0) return;
      if (waiter) {
        const current = waiter;
        waiter = null;
        current.resolve({ value: batch, done: false });
      } else {
        queue.push(batch);
      }
    },
    close() {
      if (closed || hasFailure) return;
      closed = true;
      if (waiter) {
        const current = waiter;
        waiter = null;
        current.resolve({ value: undefined, done: true });
      }
    },
    fail(error) {
      if (closed || hasFailure) return;
      hasFailure = true;
      failure = error;
      if (waiter) {
        const current = waiter;
        waiter = null;
        current.reject(error);
      }
    },
    iterable: {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (queue.length > 0) {
              return Promise.resolve({ value: queue.shift()!, done: false });
            }
            if (hasFailure) {
              return Promise.reject(failure);
            }
            if (closed) {
              return Promise.resolve({ value: undefined, done: true });
            }
            return new Promise<IteratorResult<readonly T[]>>((resolve, reject) => {
              waiter = { resolve, reject };
            });
          },
        };
      },
    },
  };
}

async function cleanupTemporarySourceFile(
  db: Database,
  objectStorage: ObjectStorageClient,
  sourceFileId: number | null,
  objectKey: string | null,
): Promise<void> {
  if (!sourceFileId) return;
  try {
    if (objectKey) {
      try {
        await objectStorage.deleteObject(objectKey);
        await db
          .update(schema.sysFiles)
          .set({ status: FILE_STATUSES.CLEANED })
          .where(eq(schema.sysFiles.id, sourceFileId));
        return;
      } catch {
        // Fall through to mark pending_cleanup so the scheduled cleanup job retries deletion.
      }
    }
    await db
      .update(schema.sysFiles)
      .set({ status: FILE_STATUSES.PENDING_CLEANUP })
      .where(
        and(
          eq(schema.sysFiles.id, sourceFileId),
          eq(schema.sysFiles.bizType, FILE_BIZ_TYPES.IMPORT_SOURCE),
        ),
      );
  } catch (error) {
    logger.warn(
      { scope: "imports:worker", sourceFileId, err: error },
      "[imports:worker] Failed to schedule cleanup for temporary import source file",
    );
  }
}

export interface CreateImportJobsWorkerOptions {
  readonly db: Database;
  readonly redis: Redis;
  readonly authzService: AuthzService;
  readonly objectStorage: ObjectStorageClient;
  readonly fileStorage: FileStorageService;
  readonly settings: SettingsReader;
  readonly eventHub: RealtimeEventHub;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly definitions: ReadonlyMap<string, AnyImportDefinition>;
  readonly queueName?: string;
  readonly prefix?: string;
  readonly concurrency?: number;
  readonly batchSize?: number;
}

export type ImportJobsWorkerHandle = ManagedWorkerHandle<ImportJobQueuePayload>;

export function createImportJobsWorker(
  options: CreateImportJobsWorkerOptions,
): ImportJobsWorkerHandle {
  const {
    db,
    redis,
    authzService,
    objectStorage,
    fileStorage,
    settings,
    eventHub,
    fieldCryptoKeyRing,
    definitions,
  } = options;
  const queueName = options.queueName ?? QUEUE_NAMES.IMPORT_JOBS;
  const prefix = options.prefix ?? BULLMQ_KEY_PREFIX;
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_ASYNC_IMPORT_BATCH_SIZE);

  const importRuntime: ImportRuntime = {
    db,
    authzService,
    fileStorage,
    settings,
    fieldCryptoKeyRing,
    eventHub,
  };

  const worker = new Worker<ImportJobQueuePayload>(
    queueName,
    async (bullJob) => {
      const { importJobId } = bullJob.data;
      const [job] = await db
        .select()
        .from(schema.sysImportJobs)
        .where(eq(schema.sysImportJobs.id, importJobId))
        .limit(1);

      if (
        !job ||
        (job.status !== IMPORT_JOB_STATUSES.PENDING &&
          job.status !== IMPORT_JOB_STATUSES.PROCESSING)
      ) {
        return { skipped: true };
      }

      const definition = definitions.get(job.module);
      const locale = job.preferences.locale;
      const t = createApiTranslator(locale);

      let sourceObjectKey: string | null = null;
      let knownTotalRows = job.totalRows;
      let tempDir: string | undefined;

      const recordWorkerAuditLog = async (
        finishedAt: Date,
        statusCode: number,
        details: Record<string, unknown>,
      ) => {
        try {
          await db.insert(schema.sysAuditLogs).values({
            userId: job.createdBy,
            action: definition?.permission ?? `import:${job.module}`,
            method: "POST",
            path: definition?.path ?? `/api/${job.module}/import`,
            durationMs: Math.max(0, finishedAt.getTime() - job.createdAt.getTime()),
            statusCode,
            payload: {
              before: null,
              after: { module: job.module, policy: job.policy, jobId: importJobId, ...details },
            },
          });
        } catch {
          logger.warn(
            { scope: "imports:worker", importJobId, module: job.module, statusCode },
            "Failed to write import Audit Log",
          );
        }
      };

      const failJob = async (errorCode: string, errorMessage: string) => {
        const finishedAt = new Date();
        await db
          .update(schema.sysImportJobs)
          .set({
            status: IMPORT_JOB_STATUSES.FAILED,
            phase: null,
            totalRows: knownTotalRows,
            createdCount: 0,
            updatedCount: 0,
            skippedCount: 0,
            errorCode,
            errorMessage,
            finishedAt,
          })
          .where(eq(schema.sysImportJobs.id, importJobId));

        await recordWorkerAuditLog(finishedAt, errorCode === "FORBIDDEN" ? 403 : 400, {
          status: IMPORT_JOB_STATUSES.FAILED,
          errorCode,
        });

        await eventHub.publishToUser(job.createdBy, {
          type: REALTIME_EVENT_TYPES.IMPORT_COMPLETED,
          payload: {
            jobId: importJobId,
            module: job.module,
            status: "failed",
            fileName: job.fileName,
            totalRows: knownTotalRows,
            importedCount: 0,
            createdCount: 0,
            updatedCount: 0,
            skippedCount: 0,
            failedRowCount: 0,
            errorCount: 0,
            errorReportFileId: null,
            errorReportFileName: null,
            errorReportUploadFailed: false,
            message: errorMessage,
            completedAt: finishedAt.toISOString(),
          },
        });
      };

      try {
        if (!definition) {
          throw new UnrecoverableError(`Unknown import module: ${job.module}`);
        }

        await db
          .update(schema.sysImportJobs)
          .set({
            status: IMPORT_JOB_STATUSES.PROCESSING,
            phase: "validating",
          })
          .where(eq(schema.sysImportJobs.id, importJobId));

        const actor = await authzService.getSnapshot(job.createdBy);
        if (
          !actor ||
          actor.deptId === null ||
          actor.deptId !== job.deptId ||
          !hasPermissions(actor.permissions, actor.isSuperAdmin, definition.permission) ||
          !availablePolicies(definition, actor).includes(job.policy)
        ) {
          await failJob("FORBIDDEN", localizeError(locale, "errors.forbidden"));
          return { importJobId, status: "failed" };
        }

        if (!job.sourceFileId) {
          await failJob("SOURCE_MISSING", localizeError(locale, "errors.importJobNotFound"));
          return { importJobId, status: "failed" };
        }

        const [sourceFile] = await db
          .select({ id: schema.sysFiles.id, objectKey: schema.sysFiles.objectKey })
          .from(schema.sysFiles)
          .where(eq(schema.sysFiles.id, job.sourceFileId))
          .limit(1);
        if (!sourceFile) {
          await failJob("SOURCE_MISSING", localizeError(locale, "errors.importJobNotFound"));
          return { importJobId, status: "failed" };
        }
        sourceObjectKey = sourceFile.objectKey;

        // Stream workbook from Object Storage straight to a temporary disk file (O(chunk) RAM).
        tempDir = await mkdtemp(join(tmpdir(), "tenson-import-"));
        const tempFilePath = join(tempDir, "source.xlsx");
        const objectStream = await objectStorage.readObject(sourceFile.objectKey);
        await pipeline(objectStream, createWriteStream(tempFilePath));

        const columns = definition.columns(locale);
        const workbook = {
          filePath: tempFilePath,
          requiredHeaders: requiredImportHeaders(definition, columns, job.policy),
          headerAliases: buildHeaderAliases(definition),
          headerLabels: new Map(columns.map(({ key, header }) => [key, header])),
          locale,
          batchSize,
        };
        const dictionaries = await loadExcelDictTranslatorFromDb(
          db,
          columns.flatMap(({ dictCode }) => (dictCode ? [dictCode] : [])),
          locale,
        );

        const batchCtx: ImportBatch = {
          runtime: importRuntime,
          actor: { ...actor, deptId: actor.deptId },
          locale,
          policy: job.policy,
          dictionaries,
        };

        // Pass 1: Stream row batches, validate against DB per batch, and lazily stream failed rows
        // directly into an Import Error Report workbook in Object Storage.
        const inlineErrors: ImportRowError[] = [];
        let totalRows = 0;
        let failedRowCount = 0;
        let errorCount = 0;

        const reportState: {
          channel: AsyncBatchChannel<FailedImportRowRecord> | null;
          uploadPromise: ReturnType<typeof uploadImportErrorReport> | null;
        } = { channel: null, uploadPromise: null };

        const ensureReportUpload = () => {
          if (reportState.channel || !fileStorage.isConfigured) return;
          reportState.channel = createAsyncBatchChannel<FailedImportRowRecord>();
          reportState.uploadPromise = uploadImportErrorReport(
            definition,
            batchCtx,
            columns,
            job.preferences,
            reportState.channel.iterable,
          ).catch(() => {
            logger.error(
              { scope: "imports:worker", importJobId },
              "Failed to persist async import error report",
            );
            return { fileId: null, fileName: null, uploadFailed: true };
          });
        };

        try {
          const validate = createImportValidator(definition, columns);
          for await (const rows of iterateExcelRowBatchesFromFile(workbook)) {
            const { errors, failedRows } = await validate(batchCtx, rows);
            totalRows += rows.length;
            failedRowCount += failedRows.length;
            errorCount += errors.length;
            inlineErrors.push(...errors.slice(0, MAX_INLINE_ERRORS - inlineErrors.length));
            if (failedRows.length > 0) {
              ensureReportUpload();
              reportState.channel?.push(failedRows);
            }

            await db
              .update(schema.sysImportJobs)
              .set({ processedRows: totalRows, errorCount, failedRowCount })
              .where(eq(schema.sysImportJobs.id, importJobId));

            await eventHub.publishToUser(job.createdBy, {
              type: REALTIME_EVENT_TYPES.IMPORT_PROGRESS,
              payload: {
                jobId: importJobId,
                module: job.module,
                phase: "validating",
                processedRows: totalRows,
                totalRows: null,
                errorCount,
                updatedAt: new Date().toISOString(),
              },
            });
          }
        } catch (error) {
          reportState.channel?.fail(error);
          await reportState.uploadPromise;
          throw error;
        }

        if (errorCount > 0) {
          reportState.channel?.close();
          const reportOutcome = reportState.uploadPromise
            ? await reportState.uploadPromise
            : { fileId: null, fileName: null, uploadFailed: false };

          const finishedAt = new Date();
          const summaryMessage = t("excel.importValidationSummary", {
            totalRows,
            failedRowCount,
            errorCount,
          });
          const errorsTruncated = errorCount > MAX_INLINE_ERRORS;

          await db
            .update(schema.sysImportJobs)
            .set({
              status: IMPORT_JOB_STATUSES.VALIDATION_FAILED,
              phase: null,
              totalRows,
              processedRows: totalRows,
              failedRowCount,
              errorCount,
              inlineErrors,
              errorsTruncated,
              errorReportFileId: reportOutcome.fileId,
              errorReportUploadFailed: reportOutcome.uploadFailed,
              errorCode: "IMPORT_VALIDATION_FAILED",
              errorMessage: summaryMessage,
              finishedAt,
            })
            .where(eq(schema.sysImportJobs.id, importJobId));

          await recordWorkerAuditLog(finishedAt, 422, {
            status: "validation_failed",
            totalRows,
            failedRowCount,
            errorCount,
            importedCount: 0,
            errorReportFileId: reportOutcome.fileId,
            errorReportUploadFailed: reportOutcome.uploadFailed,
          });

          await eventHub.publishToUser(job.createdBy, {
            type: REALTIME_EVENT_TYPES.IMPORT_COMPLETED,
            payload: {
              jobId: importJobId,
              module: job.module,
              status: "validation_failed",
              fileName: job.fileName,
              totalRows,
              importedCount: 0,
              createdCount: 0,
              updatedCount: 0,
              skippedCount: 0,
              failedRowCount,
              errorCount,
              errorReportFileId: reportOutcome.fileId,
              errorReportFileName: reportOutcome.fileName,
              errorReportUploadFailed: reportOutcome.uploadFailed,
              message: summaryMessage,
              completedAt: finishedAt.toISOString(),
            },
          });

          return { importJobId, status: "validation_failed", totalRows, errorCount };
        }

        // Pass 2: Stream rows in bounded batches inside a single atomic transaction so any
        // conflict or error in a later chunk rolls back all earlier chunks cleanly (ADR-0013).
        knownTotalRows = totalRows;
        await db
          .update(schema.sysImportJobs)
          .set({ phase: "committing", totalRows, processedRows: 0 })
          .where(eq(schema.sysImportJobs.id, importJobId));

        const publishCommitProgress = (processedRows: number) =>
          eventHub.publishToUser(job.createdBy, {
            type: REALTIME_EVENT_TYPES.IMPORT_PROGRESS,
            payload: {
              jobId: importJobId,
              module: job.module,
              phase: "committing",
              processedRows,
              totalRows,
              errorCount: 0,
              updatedAt: new Date().toISOString(),
            },
          });
        await publishCommitProgress(0);

        const { finishedAt, createdCount, updatedCount, skippedCount } =
          await authzService.withTransaction(async (outerTx, invalidate) => {
            const txAuthzService: AuthzService = {
              ...authzService,
              withTransaction: async (fn) => fn(outerTx, invalidate),
            };
            const txSettings = createSettingsReader(createConfigValues(outerTx, redis));
            const txBatchCtx = {
              ...batchCtx,
              runtime: {
                ...batchCtx.runtime,
                db: outerTx,
                authzService: txAuthzService,
                settings: txSettings,
              },
            };

            let createdCount = 0;
            let updatedCount = 0;
            let skippedCount = 0;
            const validate = createImportValidator(definition, columns);
            for await (const rows of iterateExcelRowBatchesFromFile(workbook)) {
              const { errors, plan, result } = await validate(txBatchCtx, rows);
              if (errors.length || plan.creates.length + plan.matches.length !== rows.length) {
                throw DomainError.conflict("errors.importConflict");
              }
              await definition.commit(txBatchCtx, plan, result);
              createdCount += result.createdCount;
              updatedCount += result.updatedCount;
              skippedCount += result.skippedCount;
            }

            // Polling and SSE must agree even if a later chunk rolls back the entire workbook.
            const finishedAt = new Date();
            await outerTx
              .update(schema.sysImportJobs)
              .set({
                status: IMPORT_JOB_STATUSES.COMPLETED,
                phase: null,
                totalRows,
                processedRows: totalRows,
                createdCount,
                updatedCount,
                skippedCount,
                finishedAt,
              })
              .where(eq(schema.sysImportJobs.id, importJobId));
            return { finishedAt, createdCount, updatedCount, skippedCount };
          });

        await publishCommitProgress(totalRows);
        const importedCount = createdCount + updatedCount;
        await recordWorkerAuditLog(finishedAt, 200, {
          status: "succeeded",
          totalRows,
          importedCount,
          createdCount,
          updatedCount,
          skippedCount,
        });

        await eventHub.publishToUser(job.createdBy, {
          type: REALTIME_EVENT_TYPES.IMPORT_COMPLETED,
          payload: {
            jobId: importJobId,
            module: job.module,
            status: "completed",
            fileName: job.fileName,
            totalRows,
            importedCount,
            createdCount,
            updatedCount,
            skippedCount,
            failedRowCount: 0,
            errorCount: 0,
            errorReportFileId: null,
            errorReportFileName: null,
            errorReportUploadFailed: false,
            message: null,
            completedAt: finishedAt.toISOString(),
          },
        });

        return { importJobId, status: "completed", totalRows, importedCount };
      } catch (error) {
        if (!definition) {
          await failJob("UNKNOWN_IMPORT_MODULE", t("errors.badRequest"));
          throw error;
        }
        if (error instanceof ExcelImportError || error instanceof DomainError) {
          await failJob(error.code, localizeError(locale, error.messageKey, error.messageParams));
          return { importJobId, status: "failed", code: error.code };
        }
        logger.error(
          { scope: "imports:worker", importJobId, module: job.module, err: error },
          "[imports:worker] Async import job failed unexpectedly",
        );
        await failJob("INTERNAL_ERROR", localizeError(locale, "errors.internal"));
        throw error;
      } finally {
        if (tempDir) {
          await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        }
        await cleanupTemporarySourceFile(db, objectStorage, job.sourceFileId, sourceObjectKey);
      }
    },
    {
      connection: createBullMQConnectionOptions(redis),
      prefix,
      concurrency,
    },
  );

  return wrapManagedWorker(worker, {
    logTag: "imports:worker",
    queueName,
  });
}
