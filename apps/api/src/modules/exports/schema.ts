import { z } from "@hono/zod-openapi";
import { EXPORT_BIZ_TYPE_VALUES, EXPORT_JOB_STATUS_VALUES } from "@workspace/shared";

export function exportRequestSchema<TFilters>(filters: z.ZodType<TFilters>) {
  return z.strictObject({
    filters,
    rows: z.strictObject({ kind: z.literal("filtered") }),
    columns: z.strictObject({ kind: z.literal("standard") }),
  });
}

export type ExportRequest<TFilters> = z.output<ReturnType<typeof exportRequestSchema<TFilters>>>;

export const exportJobIdParamSchema = z.object({
  id: z.coerce
    .number()
    .int()
    .positive()
    .openapi({
      param: { name: "id", in: "path" },
      example: 1,
    }),
});

export const listExportJobsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum(EXPORT_JOB_STATUS_VALUES).optional(),
});

export const exportJobItemSchema = z
  .object({
    id: z.number().int().positive(),
    bizType: z.enum(EXPORT_BIZ_TYPE_VALUES),
    fileName: z.string(),
    status: z.enum(EXPORT_JOB_STATUS_VALUES),
    totalRows: z.number().int().nonnegative(),
    fileId: z.number().int().positive().nullable(),
    errorMessage: z.string().nullable(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .openapi("ExportJobItem");

export const acceptedExportSchema = z
  .object({ mode: z.literal("async"), job: exportJobItemSchema })
  .openapi("AcceptedExport");

export const listExportJobsResponseSchema = z
  .object({
    items: z.array(exportJobItemSchema),
    total: z.number().int().nonnegative(),
    activeCount: z.number().int().nonnegative(),
    syncExportMaxRows: z.number().int().positive(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .openapi("ExportJobListResponse");

export const exportDownloadUrlResponseSchema = z
  .object({
    jobId: z.number().int().positive(),
    fileId: z.number().int().positive(),
    fileName: z.string(),
    downloadUrl: z.url(),
    expiresInSeconds: z.number().int().positive(),
    expiresAt: z.string(),
  })
  .openapi("ExportDownloadUrlResponse");

export type ExportJobItemDto = z.infer<typeof exportJobItemSchema>;
export type ExportJobListResponseDto = z.infer<typeof listExportJobsResponseSchema>;
export type ExportDownloadUrlResponseDto = z.infer<typeof exportDownloadUrlResponseSchema>;
