import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import { type Database, type FieldCryptoKeyRing, schema } from "@tenson/db";
import {
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  IMPORT_JOB_STATUSES,
  type ImportConflictPolicy,
  type ImportRowError,
  REALTIME_EVENT_TYPES,
} from "@tenson/shared";
import { SUPPORTED_LOCALES } from "@tenson/shared/i18n";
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
import type { AuthzService, DatabaseTransaction } from "../authz/service";
import { createConfigValues } from "../configs/values";
import type { RealtimeEventHub } from "../events/hub";
import {
  buildTimestampedExcelFileName,
  createImportErrorReportStream,
  ExcelImportError,
  type FailedImportRowRecord,
  iterateExcelRowBatchesFromFile,
  loadExcelDictTranslatorFromDb,
  normalizeExcelHeader,
  XLSX_MIME_TYPE,
} from "../excel";
import { createSettingsReader, type SettingsReader } from "../settings/reader";
import {
  type FileStorageService,
  ManagedFileUploadError,
  type ObjectStorageClient,
} from "../storage";
import {
  createImportMatcher,
  type ImportTarget,
  type MatchedImportRow,
  prepareImportUpdate,
  verifyImportMatches,
} from "./matching";
import type { ImportJobQueuePayload } from "./queue";
import type { AnyImportDefinition, ImportBatch, ImportColumn, ImportRuntime } from "./service";

const ERROR_REPORT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INLINE_ERRORS = 200;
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

function buildHeaderAliases(definition: AnyImportDefinition): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const locale of SUPPORTED_LOCALES) {
    for (const { key, header } of definition.columns(locale)) {
      aliases.set(normalizeExcelHeader(key).toLowerCase(), key);
      aliases.set(normalizeExcelHeader(header).toLowerCase(), key);
    }
  }
  return aliases;
}

function availablePoliciesForActor(
  definition: AnyImportDefinition,
  actor: AuthzSnapshot,
): readonly ImportConflictPolicy[] {
  return definition.policies.filter(
    (policy) =>
      policy !== "update" ||
      hasPermissions(
        actor.permissions,
        actor.isSuperAdmin,
        definition.matching!.update!.permission,
      ),
  );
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
      const tempFilePath = join(tmpdir(), `tenson-import-${importJobId}-${randomUUID()}.xlsx`);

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

        await db
          .insert(schema.sysAuditLogs)
          .values({
            userId: job.createdBy,
            action: definition?.permission ?? `import:${job.module}`,
            method: "POST",
            path: definition?.path ?? `/api/${job.module}/import`,
            durationMs: Math.max(0, finishedAt.getTime() - job.createdAt.getTime()),
            statusCode: errorCode === "FORBIDDEN" ? 403 : 400,
            payload: {
              before: null,
              after: {
                module: job.module,
                policy: job.policy,
                jobId: importJobId,
                status: IMPORT_JOB_STATUSES.FAILED,
                errorCode,
              },
            },
          })
          .catch(() => undefined);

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
          await failJob("UNKNOWN_IMPORT_MODULE", t("errors.badRequest"));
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
          !availablePoliciesForActor(definition, actor).includes(job.policy)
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
        const objectStream = await objectStorage.readObject(sourceFile.objectKey);
        await pipeline(objectStream, createWriteStream(tempFilePath));

        const columns = definition.columns(locale);
        const fields = new Map<string, ImportColumn<string>>(
          columns.map((column) => [column.key, column]),
        );
        const aliases = buildHeaderAliases(definition);
        const required = new Set<string>(definition.matching?.keys);
        if (job.policy === "error") {
          for (const column of columns) {
            if (column.required) required.add(column.key);
          }
        }
        const requiredHeaders = [...required];
        const headerLabels = new Map(columns.map(({ key, header }) => [key, header]));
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
        const uniqueColumns = columns.flatMap(({ key, unique }) =>
          unique ? [{ key, unique, seen: new Map<string, number>() }] : [],
        );
        const inlineErrors: ImportRowError[] = [];
        let totalRows = 0;
        let failedRowCount = 0;
        let errorCount = 0;

        const reportState: {
          channel: AsyncBatchChannel<FailedImportRowRecord> | null;
          uploadPromise: Promise<{
            fileId: number | null;
            fileName: string | null;
            uploadFailed: boolean;
          }> | null;
        } = { channel: null, uploadPromise: null };

        const ensureReportUpload = () => {
          if (reportState.channel || !fileStorage.isConfigured) return;
          reportState.channel = createAsyncBatchChannel<FailedImportRowRecord>();
          const { stream, completion } = createImportErrorReportStream({
            columns,
            failedRowBatches: reportState.channel.iterable,
            preferences: job.preferences,
          });
          reportState.uploadPromise = Promise.all([
            fileStorage.createManagedFileFromStream({
              originalName: buildTimestampedExcelFileName(
                definition.reportName(locale),
                job.preferences.timezone,
              ),
              mimeType: XLSX_MIME_TYPE,
              extension: ".xlsx",
              bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
              importModule: definition.module,
              deptId: actor.deptId!,
              createdBy: actor.userId,
              expiresAt: new Date(Date.now() + ERROR_REPORT_TTL_MS),
              body: stream,
            }),
            completion,
          ])
            .then(([managedFile]) => ({
              fileId: managedFile.id,
              fileName: managedFile.originalName,
              uploadFailed: false,
            }))
            .catch((error) => {
              stream.destroy();
              if (!(error instanceof ManagedFileUploadError)) {
                logger.error(
                  { scope: "imports:worker", importJobId, err: error },
                  "[imports:worker] Failed to persist async import error report",
                );
              }
              return { fileId: null, fileName: null, uploadFailed: true };
            });
        };

        try {
          for await (const rows of iterateExcelRowBatchesFromFile({
            filePath: tempFilePath,
            requiredHeaders,
            headerAliases: aliases,
            headerLabels,
            locale,
            batchSize,
          })) {
            const source = {
              rows,
              candidates(key: string) {
                const unique = fields.get(key)?.unique;
                if (!unique) return [];
                return [
                  ...new Set(
                    rows.map(({ cells }) => unique.normalize(cells[key] ?? "")).filter(Boolean),
                  ),
                ];
              },
            };

            const validate = await definition.preload(batchCtx, source);
            const match = definition.matching
              ? createImportMatcher(
                  columns,
                  definition.matching.keys,
                  await definition.matching.load(batchCtx, source),
                )
              : undefined;

            const failedBatch: FailedImportRowRecord[] = [];
            for (const row of rows) {
              totalRows += 1;
              const { rowNumber, cells } = row;
              const rowIssues: ImportRowError[] = [];
              const report = (field: string, message: string) => {
                const column = fields.get(field);
                const value = cells[field] ?? "";
                const entry: ImportRowError = {
                  rowNumber,
                  field,
                  fieldLabel: column?.header ?? field,
                  message,
                  value: column?.sanitizeValue ? column.sanitizeValue(value) : value.slice(0, 120),
                };
                rowIssues.push(entry);
                errorCount += 1;
                if (inlineErrors.length < MAX_INLINE_ERRORS) {
                  inlineErrors.push(entry);
                }
              };

              for (const { key, unique, seen } of uniqueColumns) {
                const value = unique.normalize(cells[key] ?? "");
                if (!value) continue;
                const first = seen.get(value);
                if (first !== undefined) report(key, unique.repeated(first));
                else seen.set(value, rowNumber);
              }

              const hit = match?.(cells);
              if (!hit || hit.kind === "create") {
                await validate(row, report);
              } else if (hit.kind !== "matched") {
                report(
                  hit.key,
                  t(hit.kind === "missing" ? "excel.matchRequired" : "excel.uniqueConflict"),
                );
              } else if (job.policy === "error") {
                report(definition.matching!.keys[0], t("excel.uniqueConflict"));
              } else if (job.policy === "update") {
                const update = definition.matching!.update!;
                prepareImportUpdate(hit.target, update.fields, cells, (values) =>
                  update.validate(batchCtx, values, report),
                );
              }

              if (rowIssues.length > 0) {
                failedRowCount += 1;
                const reasons = rowIssues.map(
                  ({ fieldLabel, message }) => `[${fieldLabel}] ${message}`,
                );
                failedBatch.push({
                  rowNumber,
                  cells,
                  errorSummary: reasons.join(locale === "en-US" ? "; " : "；"),
                });
              }
            }

            if (failedBatch.length > 0) {
              ensureReportUpload();
              reportState.channel?.push(failedBatch);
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
          if (reportState.uploadPromise) {
            await reportState.uploadPromise.catch(() => undefined);
          }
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

          await db
            .insert(schema.sysAuditLogs)
            .values({
              userId: job.createdBy,
              action: definition.permission,
              method: "POST",
              path: definition.path,
              durationMs: Math.max(0, finishedAt.getTime() - job.createdAt.getTime()),
              statusCode: 422,
              payload: {
                before: null,
                after: {
                  module: job.module,
                  policy: job.policy,
                  jobId: importJobId,
                  status: "validation_failed",
                  totalRows,
                  failedRowCount,
                  errorCount,
                  importedCount: 0,
                  errorReportFileId: reportOutcome.fileId,
                  errorReportUploadFailed: reportOutcome.uploadFailed,
                },
              },
            })
            .catch(() => undefined);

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

        let committedProcessedRows = 0;
        let createdCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;

        const authorize = async (tx: DatabaseTransaction) => {
          const current = await authzService.getLockedSnapshot(tx, actor.userId);
          if (
            !current ||
            current.deptId !== actor.deptId ||
            !hasPermissions(current.permissions, current.isSuperAdmin, definition.permission) ||
            !availablePoliciesForActor(definition, current).includes(job.policy)
          ) {
            throw DomainError.conflict("errors.importConflict");
          }
          return current;
        };

        await authzService.withTransaction(async (outerTx, invalidate) => {
          const txDb = outerTx as unknown as Database;
          const txAuthzService: AuthzService = {
            ...authzService,
            withTransaction: async (fn) => fn(outerTx, invalidate),
          };
          const txSettings = createSettingsReader(createConfigValues(txDb, redis));
          const txBatchCtx = {
            ...batchCtx,
            runtime: {
              ...batchCtx.runtime,
              db: txDb,
              authzService: txAuthzService,
              settings: txSettings,
            },
          };

          for await (const rows of iterateExcelRowBatchesFromFile({
            filePath: tempFilePath,
            requiredHeaders,
            headerAliases: aliases,
            headerLabels,
            locale,
            batchSize,
          })) {
            const source = {
              rows,
              candidates(key: string) {
                const unique = fields.get(key)?.unique;
                if (!unique) return [];
                return [
                  ...new Set(
                    rows.map(({ cells }) => unique.normalize(cells[key] ?? "")).filter(Boolean),
                  ),
                ];
              },
            };

            const validate = await definition.preload(txBatchCtx, source);
            const match = definition.matching
              ? createImportMatcher(
                  columns,
                  definition.matching.keys,
                  await definition.matching.load(txBatchCtx, source),
                )
              : undefined;

            const creates: unknown[] = [];
            const matches: MatchedImportRow<string, ImportTarget<string>>[] = [];
            let chunkConflict = false;
            const reportConflict = () => {
              chunkConflict = true;
            };

            for (const row of rows) {
              const { cells } = row;
              const hit = match?.(cells);
              if (!hit || hit.kind === "create") {
                const input = await validate(row, reportConflict);
                if (input !== undefined) creates.push(input);
              } else if (hit.kind !== "matched") {
                chunkConflict = true;
              } else if (job.policy === "error") {
                chunkConflict = true;
              } else if (job.policy === "skip") {
                matches.push({ kind: "skip", target: hit.target, unique: hit.unique, values: {} });
              } else {
                const update = definition.matching!.update!;
                const prepared = prepareImportUpdate(hit.target, update.fields, cells, (values) =>
                  update.validate(txBatchCtx, values, reportConflict),
                );
                if (prepared) matches.push({ ...prepared, unique: hit.unique });
              }
            }

            if (chunkConflict || creates.length + matches.length !== rows.length) {
              throw DomainError.conflict("errors.importConflict");
            }

            const batchUpdated = matches.filter(({ kind }) => kind === "update").length;
            const batchSkipped = matches.length - batchUpdated;
            const batchResult = {
              totalRows: rows.length,
              createdCount: creates.length,
              updatedCount: batchUpdated,
              skippedCount: batchSkipped,
              importedCount: creates.length + batchUpdated,
            };

            const verifyMatches = (locked: readonly ImportTarget<string>[]) => {
              if (definition.matching) {
                verifyImportMatches(columns, definition.matching.keys, matches, locked);
              }
            };

            await definition.commit(
              txBatchCtx,
              { creates, matches, authorize, verifyMatches },
              batchResult,
            );

            committedProcessedRows += rows.length;
            createdCount += creates.length;
            updatedCount += batchUpdated;
            skippedCount += batchSkipped;

            await outerTx
              .update(schema.sysImportJobs)
              .set({
                processedRows: committedProcessedRows,
              })
              .where(eq(schema.sysImportJobs.id, importJobId));

            await eventHub.publishToUser(job.createdBy, {
              type: REALTIME_EVENT_TYPES.IMPORT_PROGRESS,
              payload: {
                jobId: importJobId,
                module: job.module,
                phase: "committing",
                processedRows: committedProcessedRows,
                totalRows,
                errorCount: 0,
                updatedAt: new Date().toISOString(),
              },
            });
          }
        });

        const finishedAt = new Date();
        const importedCount = createdCount + updatedCount;

        await db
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

        await db
          .insert(schema.sysAuditLogs)
          .values({
            userId: job.createdBy,
            action: definition.permission,
            method: "POST",
            path: definition.path,
            durationMs: Math.max(0, finishedAt.getTime() - job.createdAt.getTime()),
            statusCode: 200,
            payload: {
              before: null,
              after: {
                module: job.module,
                policy: job.policy,
                jobId: importJobId,
                status: "succeeded",
                totalRows,
                importedCount,
                createdCount,
                updatedCount,
                skippedCount,
              },
            },
          })
          .catch(() => undefined);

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
        if (error instanceof ExcelImportError) {
          await failJob(error.code, localizeError(locale, error.messageKey, error.messageParams));
          return { importJobId, status: "failed", code: error.code };
        }
        if (error instanceof DomainError) {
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
        await rm(tempFilePath, { force: true }).catch(() => undefined);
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
