import { type Database, schema } from "@workspace/db";
import {
  type AuthzSnapshot,
  DEFAULT_EXPORT_RETENTION_DAYS,
  EXPORT_BIZ_TYPES,
  EXPORT_JOB_STATUSES,
  EXPORT_RETENTION_CONFIG_KEY,
  type ExportJobStatus,
} from "@workspace/shared";
import { and, count, desc, eq } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { createFileStorageService, type ObjectStorageClient } from "../storage";
import type { UserFilterInput } from "../users/service";
import type { ExportJobsQueueHandle } from "./queue";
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
 * Reads export retention days from System Config (`export.retention_days`), falling back to 7 days.
 */
export async function resolveExportRetentionDays(
  db: Database,
  fallbackDays: number = DEFAULT_EXPORT_RETENTION_DAYS,
): Promise<number> {
  const [row] = await db
    .select({ configValue: schema.sysConfigs.configValue })
    .from(schema.sysConfigs)
    .where(eq(schema.sysConfigs.configKey, EXPORT_RETENTION_CONFIG_KEY))
    .limit(1);

  if (!row) {
    return fallbackDays;
  }

  const parsed = Number.parseInt(row.configValue.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
    return fallbackDays;
  }
  return parsed;
}

export interface ExportJobsServiceOptions {
  readonly db: Database;
  readonly storage: ObjectStorageClient;
  readonly queue: ExportJobsQueueHandle;
}

export function createExportJobsService(options: ExportJobsServiceOptions) {
  const { db, storage, queue } = options;
  const fileStorageService = createFileStorageService({ db, storage });

  return {
    async enqueueUserExport(
      input: {
        readonly filters: UserFilterInput;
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
          bizType: EXPORT_BIZ_TYPES.USERS,
          fileName: input.fileName,
          queryParams: {
            ...(input.filters.keyword !== undefined ? { keyword: input.filters.keyword } : {}),
            ...(input.filters.phone !== undefined ? { phone: input.filters.phone } : {}),
            ...(input.filters.deptId !== undefined ? { deptId: input.filters.deptId } : {}),
            ...(input.filters.status !== undefined ? { status: input.filters.status } : {}),
            sortBy: input.filters.sortBy,
            sortOrder: input.filters.sortOrder,
          },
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

      const [totalResult, rows] = await Promise.all([
        db.select({ total: count() }).from(schema.sysExportJobs).where(whereClause),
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

      const download = await fileStorageService.createControlledDownloadUrl(row.fileId, actor);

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
