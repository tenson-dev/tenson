import type { PassThrough } from "node:stream";

import { type Database, schema } from "@workspace/db";
import {
  type AuthzSnapshot,
  DEFAULT_EXPORT_RETENTION_DAYS,
  DEFAULT_SYNC_EXPORT_MAX_ROWS,
  EXPORT_JOB_STATUSES,
  EXPORT_RETENTION_CONFIG_KEY,
  type ExportBizType,
  type ExportJobStatus,
  FILE_BIZ_TYPES,
} from "@workspace/shared";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { createConfigRuntimeReader } from "../configs/service";
import { createExcelPassThroughStream, loadExcelDictTranslatorFromDb } from "../excel";
import type { FileStorageService } from "../storage";
import type { ExportJobsQueueHandle } from "./queue";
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

/**
 * Reads export retention days from System Config (`sys.export.retentionDays`), falling back to 7 days.
 */
export async function resolveExportRetentionDays(
  db: Database,
  fallbackDays: number = DEFAULT_EXPORT_RETENTION_DAYS,
  redis?: Redis,
): Promise<number> {
  const reader = createConfigRuntimeReader({ db, redis });
  const resolved = await reader.getInt({
    key: EXPORT_RETENTION_CONFIG_KEY,
    defaultValue: fallbackDays,
    min: 1,
    max: 365,
  });
  return resolved.value;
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
  readonly queue: ExportJobsQueueHandle;
  readonly registry: ExportDefinitionRegistry;
  readonly syncExportMaxRows?: number;
}

export function createExportJobsService(options: ExportJobsServiceOptions) {
  const { db, fileStorage, queue, registry } = options;
  const syncExportMaxRows = options.syncExportMaxRows ?? DEFAULT_SYNC_EXPORT_MAX_ROWS;

  async function enqueueExportJob(
    input: {
      readonly bizType: ExportBizType;
      readonly queryParams: Record<string, unknown>;
      readonly fileName: string;
      readonly estimatedRows: number;
    },
    actor: AuthzSnapshot,
  ): Promise<ExportJobItemDto> {
    if (actor.deptId === null) {
      throw DomainError.forbidden("当前用户未绑定所属部门，无法发起异步导出任务");
    }

    const [created] = await db
      .insert(schema.sysExportJobs)
      .values({
        bizType: input.bizType,
        fileName: input.fileName,
        queryParams: input.queryParams,
        status: EXPORT_JOB_STATUSES.PENDING,
        totalRows: input.estimatedRows,
        createdBy: actor.userId,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to insert sys_export_jobs record");
    }

    try {
      await queue.enqueue({
        exportJobId: created.id,
        bizType: created.bizType,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await db
        .update(schema.sysExportJobs)
        .set({
          status: EXPORT_JOB_STATUSES.FAILED,
          errorMessage: `投递导出队列失败：${message}`,
          finishedAt: new Date(),
        })
        .where(eq(schema.sysExportJobs.id, created.id))
        .catch(() => undefined);
      throw error;
    }

    return toExportJobItemDto(created);
  }

  return {
    /**
     * Unified sync/async tabular export entry point backed by `ExportDefinitionRegistry`.
     * Validates filters, counts visible rows under the actor's Data Scope, records ONE Audit Log
     * diff, and branches cleanly between synchronous streaming (`<= syncExportMaxRows`) and
     * asynchronous BullMQ Export Job handoff (`> syncExportMaxRows`).
     */
    async executeExport(
      bizType: ExportBizType,
      rawQuery: unknown,
      actor: AuthzSnapshot,
    ): Promise<ExecuteExportResult> {
      const definition = registry.get(bizType);
      if (!definition) {
        throw DomainError.badRequest(`不支持的导出业务类型：${bizType}`);
      }

      const parsed = definition.filterSchema.safeParse(rawQuery);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        throw DomainError.badRequest(`导出筛选参数非法：${message}`);
      }

      const filters = parsed.data;
      const total = await definition.countRows(filters, actor);
      const fileName = definition.buildFileName();
      const auditFilters = definition.summarizeFiltersForAudit
        ? definition.summarizeFiltersForAudit(filters)
        : filters;

      if (total > syncExportMaxRows) {
        const cleanedQueryParams: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(filters)) {
          if (value !== undefined) {
            cleanedQueryParams[key] = value;
          }
        }

        const job = await enqueueExportJob(
          {
            bizType,
            queryParams: cleanedQueryParams,
            fileName,
            estimatedRows: total,
          },
          actor,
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

      const dictTranslator = await loadExcelDictTranslatorFromDb(db, definition.dictCodes);
      const { stream } = createExcelPassThroughStream({
        sheetName: definition.sheetName,
        columns: definition.columns,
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

      const [totalResult, activeResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysExportJobs).where(whereClause),
        db
          .select({ activeCount: count() })
          .from(schema.sysExportJobs)
          .where(
            and(
              eq(schema.sysExportJobs.createdBy, actorUserId),
              inArray(schema.sysExportJobs.status, [
                EXPORT_JOB_STATUSES.PENDING,
                EXPORT_JOB_STATUSES.PROCESSING,
              ]),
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
        total: Number(totalResult[0]?.total ?? 0),
        activeCount: Number(activeResult[0]?.activeCount ?? 0),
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
        throw DomainError.notFound("导出任务不存在");
      }

      if (row.createdBy !== actor.userId) {
        throw DomainError.forbidden("仅任务发起人可查看或下载该导出文件");
      }

      if (
        row.status === EXPORT_JOB_STATUSES.PENDING ||
        row.status === EXPORT_JOB_STATUSES.PROCESSING
      ) {
        throw DomainError.conflict("导出任务仍在后台生成中，请稍候");
      }

      if (row.status === EXPORT_JOB_STATUSES.FAILED) {
        throw DomainError.badRequest(row.errorMessage ?? "导出任务执行失败，无法下载");
      }

      if (
        row.status === EXPORT_JOB_STATUSES.EXPIRED ||
        (row.expiresAt !== null && row.expiresAt.getTime() <= Date.now())
      ) {
        throw DomainError.notFound("导出文件已过期，无法下载");
      }

      if (row.fileId === null) {
        throw DomainError.notFound("导出产物文件不存在");
      }

      const download = await fileStorage.createControlledDownloadUrl(row.fileId, actor, {
        expectedBizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
        notFoundMessage: "导出产物文件不存在",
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
