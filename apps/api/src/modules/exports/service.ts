import { randomUUID } from "node:crypto";
import type { PassThrough } from "node:stream";

import type { AgentRun } from "@workspace/agent/server";
import { type Database, schema } from "@workspace/db";
import {
  type AuthzSnapshot,
  DEFAULT_SYNC_EXPORT_MAX_ROWS,
  EXPORT_JOB_STATUSES,
  type ExportBizType,
  FILE_BIZ_TYPES,
  hasPermissions,
} from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import { and, desc, eq, inArray } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { logger } from "../../lib/observability";
import { recordAuditDiff } from "../../middlewares/audit";
import { createExcelPassThroughStream, loadExcelDictTranslatorFromDb } from "../excel";
import { enforceQuota, type Metering } from "../metering/policies";
import type { FileStorageService } from "../storage";
import { ACTIVE_EXPORT_JOB_STATUSES, type ExportJobLifecycle } from "./lifecycle";
import { exportQuotas, releaseRows, reserveRows } from "./quota";
import {
  type ExportDefinitionRegistry,
  type ExportRow,
  resolveExportPresentation,
} from "./registry";
import { createExportReader } from "./rows";
import type {
  ExportDownloadUrlResponseDto,
  ExportJobItemDto,
  ExportJobListResponseDto,
  ExportRequest,
  ListExportJobsQuery,
} from "./schema";

export function toExportJobItemDto(row: schema.ExportJobRow): ExportJobItemDto {
  return {
    id: row.id,
    bizType: row.bizType,
    fileName: row.fileName,
    status: row.status,
    totalRows: row.totalRows,
    fileId: row.fileId,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export type ExecuteExportResult =
  | {
      readonly mode: "sync";
      readonly stream: PassThrough;
      readonly fileName: string;
      readonly totalRows: number;
    }
  | {
      readonly mode: "async";
      readonly job: ExportJobItemDto;
    };

export interface ExportJobsServiceOptions {
  readonly db: Database;
  readonly fileStorage: FileStorageService;
  readonly lifecycle: ExportJobLifecycle;
  readonly registry: ExportDefinitionRegistry;
  readonly metering?: Metering;
  readonly syncExportMaxRows?: number;
}

export function createExportJobsService(options: ExportJobsServiceOptions) {
  const { db, fileStorage, lifecycle, registry, metering } = options;
  const syncExportMaxRows = options.syncExportMaxRows ?? DEFAULT_SYNC_EXPORT_MAX_ROWS;

  return {
    // 路由校验过的请求原样入库，后台每次执行时按同一声明复核。
    async executeExport(
      bizType: ExportBizType,
      request: ExportRequest<Record<string, unknown>>,
      actor: AuthzSnapshot,
      preferences: RegionalPreferences,
      delivery: "auto" | "async" = "auto",
      agentRun?: AgentRun,
    ): Promise<ExecuteExportResult> {
      const definition = registry.get(bizType);
      if (!definition) {
        throw DomainError.badRequest("errors.exportTypeUnsupported", { type: bizType });
      }

      const summary = { bizType, rows: request.rows.kind, columns: request.columns.kind };
      recordAuditDiff({
        meta:
          request.rows.kind === "selected"
            ? { ...summary, selectedCount: request.rows.ids.length }
            : summary,
      });
      const presentation = resolveExportPresentation(definition, preferences, request.columns);
      const reader = createExportReader(definition, request, actor);
      let total = await reader.count();
      const fileName = presentation.buildFileName();
      const quotas = metering ? await exportQuotas(db, actor) : [];
      const batches = reader.batches();
      // A filtered result can change after count(). With a row cap, determine the exact
      // synchronous charge before sending headers, stopping at the dispatch threshold.
      let buffered: ExportRow[] | undefined;
      if (
        delivery === "auto" &&
        total <= syncExportMaxRows &&
        (request.rows.kind === "selected" || quotas.some((rule) => rule.period === "month"))
      ) {
        buffered = [];
        for await (const batch of batches) {
          buffered.push(...batch);
          if (buffered.length > syncExportMaxRows) break;
        }
        total = buffered.length;
        if (total <= syncExportMaxRows) reader.assertComplete(total);
      }

      if (delivery === "async" || total > syncExportMaxRows) {
        if (actor.deptId === null) throw DomainError.forbidden("errors.exportDepartmentRequired");
        const quotaReservation = metering
          ? await reserveRows(metering, quotas, actor.deptId, total)
          : undefined;
        const job = toExportJobItemDto(
          await lifecycle
            .accept({
              quotaReservation,
              bizType,
              queryParams: agentRun ? { ...request, agentRun } : request,
              fileName,
              totalRows: total,
              createdBy: actor.userId,
              preferences,
            })
            .catch(async (error: unknown) => {
              if (metering && quotaReservation)
                await releaseRows(metering, quotaReservation, total).catch((err) => {
                  logger.warn({ err, scope: "exports" }, "Could not release export quota");
                });
              throw error;
            }),
        );

        recordAuditDiff({
          before: null,
          after: {
            mode: "async",
            exportJobId: job.id,
            estimatedRows: total,
            ...summary,
          },
        });

        return { mode: "async", job };
      }

      const dictTranslator = await loadExcelDictTranslatorFromDb(
        db,
        definition.dictCodes,
        preferences.locale,
      );
      const budgetAt = Date.now();
      const debit = { metricCode: "export.rows", quantity: BigInt(total), budgetAt } as const;
      if (metering) await enforceQuota(metering, quotas, debit);
      const { stream, completion } = createExcelPassThroughStream({
        sheetName: presentation.sheetName,
        columns: presentation.columns,
        preferences,
        batches: buffered ? [buffered] : batches,
        dictTranslator,
      });
      if (metering) {
        const idempotencyKey = `export:sync:${randomUUID()}`;
        void completion
          .then(
            ({ totalRows }) => {
              metering.record({
                metricCode: "export.rows",
                quantity: BigInt(totalRows),
                userId: actor.userId,
                deptId: actor.deptId,
                idempotencyKey,
                metadata: { bizType },
              });
            },
            () => metering.guard.release(quotas, debit),
          )
          .catch((err) => {
            logger.error(
              { err, scope: "exports", idempotencyKey },
              "Could not settle export quota",
            );
          });
      }

      recordAuditDiff({
        before: null,
        after: {
          mode: "sync",
          totalRows: total,
          ...summary,
        },
      });

      return {
        mode: "sync",
        stream,
        fileName,
        totalRows: total,
      };
    },

    async listMyExports(
      input: ListExportJobsQuery,
      actorUserId: string,
    ): Promise<ExportJobListResponseDto> {
      const conditions = [eq(schema.sysExportJobs.createdBy, actorUserId)];
      if (input.jobId) conditions.push(eq(schema.sysExportJobs.id, input.jobId));
      if (input.status) {
        conditions.push(eq(schema.sysExportJobs.status, input.status));
      }
      const whereClause = and(...conditions);

      const [total, activeCount, rows] = await Promise.all([
        db.$count(schema.sysExportJobs, whereClause),
        db.$count(
          schema.sysExportJobs,
          and(
            eq(schema.sysExportJobs.createdBy, actorUserId),
            inArray(schema.sysExportJobs.status, ACTIVE_EXPORT_JOB_STATUSES),
          ),
        ),
        db
          .select()
          .from(schema.sysExportJobs)
          .where(whereClause)
          .orderBy(desc(schema.sysExportJobs.createdAt), desc(schema.sysExportJobs.id))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map(toExportJobItemDto),
        total,
        activeCount,
        syncExportMaxRows,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async createOwnedDownloadUrl(
      jobId: number,
      actor: AuthzSnapshot,
    ): Promise<ExportDownloadUrlResponseDto> {
      const [row] = await db
        .select()
        .from(schema.sysExportJobs)
        .where(eq(schema.sysExportJobs.id, jobId))
        .limit(1);

      if (!row) {
        throw DomainError.notFound("errors.exportJobNotFound");
      }

      if (row.createdBy !== actor.userId) {
        throw DomainError.forbidden("errors.exportJobOwnerOnly");
      }

      // The workbook keeps the Data Scope used to generate it. Each new link requires
      // the current Permission of its business module, even for a historical Export Job.
      const definition = registry.get(row.bizType);
      if (
        !definition ||
        !hasPermissions(actor.permissions, actor.isSuperAdmin, definition.permission)
      ) {
        throw DomainError.forbidden("errors.forbidden");
      }

      if (
        row.status === EXPORT_JOB_STATUSES.PENDING ||
        row.status === EXPORT_JOB_STATUSES.PROCESSING
      ) {
        throw DomainError.conflict("errors.exportJobInProgress");
      }

      if (row.status === EXPORT_JOB_STATUSES.FAILED) {
        throw DomainError.badRequest("errors.exportJobFailed");
      }

      if (
        row.status !== EXPORT_JOB_STATUSES.COMPLETED ||
        (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now())
      ) {
        throw DomainError.notFound("errors.exportFileExpired");
      }

      if (row.fileId === null) {
        throw DomainError.notFound("errors.exportFileNotFound");
      }

      const download = await fileStorage.createControlledDownloadUrl(row.fileId, actor, {
        expectedBizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
        notFoundMessageKey: "errors.exportFileNotFound",
        skipAudit: true,
      });

      recordAuditDiff({
        before: null,
        after: {
          exportJobId: row.id,
          fileId: row.fileId,
          fileName: row.fileName,
          bizType: row.bizType,
        },
      });

      return {
        jobId: row.id,
        fileId: row.fileId,
        fileName: row.fileName,
        downloadUrl: download.downloadUrl,
        expiresInSeconds: download.expiresInSeconds,
        expiresAt: download.expiresAt,
      };
    },
  };
}

export type ExportJobsService = ReturnType<typeof createExportJobsService>;
