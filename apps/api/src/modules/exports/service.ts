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
  readonly syncExportMaxRows?: number;
}

export function createExportJobsService(options: ExportJobsServiceOptions) {
  const { db, fileStorage, lifecycle, registry } = options;
  const syncExportMaxRows = options.syncExportMaxRows ?? DEFAULT_SYNC_EXPORT_MAX_ROWS;

  return {
    // 路由校验过的请求原样入库，后台每次执行时按同一声明复核。
    async executeExport(
      bizType: ExportBizType,
      request: ExportRequest<Record<string, unknown>>,
      actor: AuthzSnapshot,
      preferences: RegionalPreferences,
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
      const total = await reader.count();
      const fileName = presentation.buildFileName();

      if (total > syncExportMaxRows) {
        if (actor.deptId === null) throw DomainError.forbidden("errors.exportDepartmentRequired");
        const job = toExportJobItemDto(
          await lifecycle.accept({
            bizType,
            queryParams: request,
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
            ...summary,
          },
        });

        return { mode: "async", job };
      }

      // 只有已选导出有独立上限。发送响应头前读完并复用这一批行，避免校验后再次查询。
      const batches = reader.batches();
      const buffered: ExportRow[] | undefined = request.rows.kind === "selected" ? [] : undefined;
      if (buffered) {
        for await (const batch of batches) buffered.push(...batch);
        reader.assertComplete(buffered.length);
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
        batches: buffered ? [buffered] : batches,
        dictTranslator,
      });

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
