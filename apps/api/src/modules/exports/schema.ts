import { z } from "@hono/zod-openapi";
import {
  type ExportBizType,
  type ExportColumnMapping,
  EXPORT_JOB_STATUS_VALUES,
  MAX_EXPORT_SELECTED_IDS,
  validationMessage,
} from "@workspace/shared";

export type ExportId = string | number;

export function defineExportRequest<TFilters, TId extends ExportId>(
  filters: z.ZodType<TFilters>,
  id: z.ZodType<TId>,
  pageColumns: ExportColumnMapping,
) {
  const requestSchema = z.strictObject({
    filters,
    rows: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("filtered") }),
      z.strictObject({
        kind: z.literal("selected"),
        ids: z
          .array(id)
          .min(1)
          .max(MAX_EXPORT_SELECTED_IDS)
          .refine(
            (ids) => new Set(ids).size === ids.length,
            validationMessage("validation.exportDuplicateSelection"),
          )
          .openapi({ uniqueItems: true }),
      }),
    ]),
    columns: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("standard") }),
      z.strictObject({
        kind: z.literal("visible"),
        ids: z.array(z.enum(Object.keys(pageColumns))).min(1),
      }),
    ]),
  });

  return { requestSchema, pageColumns };
}

export type ExportRequest<TFilters, TId extends ExportId = ExportId> = z.output<
  ReturnType<typeof defineExportRequest<TFilters, TId>>["requestSchema"]
>;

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
  jobId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  status: z.enum(EXPORT_JOB_STATUS_VALUES).optional(),
});

export function createExportSchemas(bizTypes: readonly ExportBizType[]) {
  const exportJobItemSchema = z
    .object({
      id: z.number().int().positive(),
      bizType: z.enum(bizTypes),
      fileName: z.string(),
      status: z.enum(EXPORT_JOB_STATUS_VALUES),
      totalRows: z.number().int().nonnegative(),
      fileId: z.number().int().positive().nullable(),
      errorCode: z.string().nullable(),
      errorMessage: z.string().nullable(),
      expiresAt: z.string().nullable(),
      createdAt: z.string(),
      finishedAt: z.string().nullable(),
    })
    .openapi("ExportJobItem");

  const acceptedExportSchema = z
    .object({ mode: z.literal("async"), job: exportJobItemSchema })
    .openapi("AcceptedExport");

  const listExportJobsResponseSchema = z
    .object({
      items: z.array(exportJobItemSchema),
      total: z.number().int().nonnegative(),
      activeCount: z.number().int().nonnegative(),
      syncExportMaxRows: z.number().int().positive(),
      page: z.number().int().positive(),
      pageSize: z.number().int().positive(),
    })
    .openapi("ExportJobListResponse");

  return { exportJobItemSchema, acceptedExportSchema, listExportJobsResponseSchema };
}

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

type ExportSchemas = ReturnType<typeof createExportSchemas>;
export type ListExportJobsQuery = z.output<typeof listExportJobsQuerySchema>;
export type ExportJobItemDto = z.infer<ExportSchemas["exportJobItemSchema"]>;
export type ExportJobListResponseDto = z.infer<ExportSchemas["listExportJobsResponseSchema"]>;
export type ExportDownloadUrlResponseDto = z.infer<typeof exportDownloadUrlResponseSchema>;
