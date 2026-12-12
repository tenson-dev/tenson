import type { PassThrough } from "node:stream";

import { type Database, schema } from "@workspace/db";
import {
  type AuthzSnapshot,
  DEFAULT_SYNC_EXPORT_MAX_ROWS,
  EXPORT_JOB_STATUSES,
  type ExportBizType,
  type ExportJobStatus,
  FILE_BIZ_TYPES,
  hasPermissions,
} from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import { and, desc, eq, inArray } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { createExcelPassThroughStream, loadExcelDictTranslatorFromDb } from "../excel";
import type { FileStorageService } from "../storage";
import { ACTIVE_EXPORT_JOB_STATUSES, type ExportJobLifecycle } from "./lifecycle";
import type { ExportDefinitionRegistry } from "./registry";
import type {
  ExportDownloadUrlResponseDto,
  ExportJobItemDto,
  ExportJobListResponseDto,
} from "./schema";

export function toExportJobItemDto(row: schema.ExportJobRow): ExportJobItemDto {
  return {
    id: row.id,
    bizType: row.bizType,
    fileName: row.fileName,
    status: row.status,
    totalRows: row.totalRows,
    fileId: row.fileId,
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
  readonly syncExportMaxRows?: number;
}

export function createExportJobsService(options: ExportJobsServiceOptions) {
  const { db, fileStorage, lifecycle, registry } = options;
  const syncExportMaxRows = options.syncExportMaxRows ?? DEFAULT_SYNC_EXPORT_MAX_ROWS;

  return {
    /**
     * Unified sync/async tabular export entry point backed by `ExportDefinitionRegistry`.
     * Validates filters, counts visible rows under the actor's Data Scope, records ONE Audit Log
     * diff, and branches cleanly between synchronous streaming (`<= syncExportMaxRows`) and
     * durable Export Job acceptance (`> syncExportMaxRows`).
     */
    async executeExport(
      bizType: ExportBizType,
      rawQuery: unknown,
      actor: AuthzSnapshot,
      preferences: RegionalPreferences,
    ): Promise<ExecuteExportResult> {
      const definition = registry.get(bizType);
      if (!definition) {
        throw DomainError.badRequest("errors.exportTypeUnsupported", { type: bizType });
      }

      const parsed = definition.filterSchema.safeParse(rawQuery);
      if (!parsed.success) {
        throw DomainError.badRequest("errors.exportFiltersInvalid");
      }

      const filters = parsed.data;
      const total = await definition.countRows(filters, actor);
      const presentation = definition.presentation(preferences);
      const fileName = presentation.buildFileName();
      const auditFilters = definition.summarizeFiltersForAudit
        ? definition.summarizeFiltersForAudit(filters)
        : filters;

      if (total > syncExportMaxRows) {
        if (actor.deptId === null) throw DomainError.forbidden("errors.exportDepartmentRequired");
        const cleanedQueryParams: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(filters)) {
          if (value !== undefined) {
            cleanedQueryParams[key] = value;
          }
        }

        const job = toExportJobItemDto(
          await lifecycle.accept({
            bizType,
            queryParams: cleanedQueryParams,
            fileName,
            totalRows: total,
            createdBy: actor.userId,
            preferences,
          }),
        );

        recordAuditDiff({
          before: null,
          after: {
            mode: "async",
            exportJobId: job.id,
            estimatedRows: total,
            fileName,
            filters: auditFilters,
          },
        });

        return { mode: "async", job };
      }

      const dictTranslator = await loadExcelDictTranslatorFromDb(
        db,
        definition.dictCodes,
        preferences.locale,
      );
      const { stream } = createExcelPassThroughStream({
        sheetName: presentation.sheetName,
        columns: presentation.columns,
        preferences,
        batches: definition.iterateBatches(filters, actor),
        dictTranslator,
      });

      recordAuditDiff({
        before: null,
        after: {
          mode: "sync",
          totalRows: total,
          fileName,
          filters: auditFilters,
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
      input: {
        readonly page: number;
        readonly pageSize: number;
        readonly status?: ExportJobStatus;
      },
      actorUserId: string,
    ): Promise<ExportJobListResponseDto> {
      const conditions = [eq(schema.sysExportJobs.createdBy, actorUserId)];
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
