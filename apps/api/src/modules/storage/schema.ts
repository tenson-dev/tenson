import { z } from "@hono/zod-openapi";
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  CLIENT_UPLOAD_FILE_BIZ_TYPE_VALUES,
  FILE_ASSOCIATION_STATUS_VALUES,
  FILE_BIZ_TYPE_VALUES,
  FILE_BIZ_TYPES,
  FILE_STATUS_VALUES,
  MANAGED_FILE_BIZ_TYPE_VALUES,
  MAX_FILE_NAME_LENGTH,
  validationMessage,
} from "@workspace/shared";

import { paginationQueryFields, sortOrderSchema } from "../../lib/list-query";
import { ATTACHMENT_DETAIL_PATHS } from "../attachments/references";

export const fileIdParamSchema = z.object({
  id: z.coerce
    .number()
    .int()
    .positive()
    .openapi({
      param: { name: "id", in: "path" },
      example: 1,
    }),
});

export const presignUploadBodySchema = z
  .object({
    fileName: z
      .string()
      .trim()
      .min(1, validationMessage("validation.fileNameRequired"))
      .max(MAX_FILE_NAME_LENGTH),
    mimeType: z.string().trim().min(1, validationMessage("validation.mimeRequired")).max(128),
    sizeBytes: z.number().int().positive(validationMessage("validation.fileNonempty")),
    bizType: z.enum(CLIENT_UPLOAD_FILE_BIZ_TYPE_VALUES).default(FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
  })
  .openapi("PresignUploadRequest");

export const presignUploadResponseSchema = z
  .object({
    fileId: z.number().int().positive(),
    uploadUrl: z.url(),
    method: z.literal("PUT"),
    headers: z.record(z.string(), z.string()),
    expiresInSeconds: z.number().int().positive(),
    expiresAt: z.string(),
  })
  .openapi("PresignUploadResponse");

export const fileItemSchema = z
  .object({
    id: z.number().int().positive(),
    originalName: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    bizType: z.enum(FILE_BIZ_TYPE_VALUES),
    status: z.enum(FILE_STATUS_VALUES),
    deptId: z.number().int().positive(),
    createdBy: z.string(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("FileItem");

export const listFilesQuerySchema = z.object({
  ...paginationQueryFields(10),
  keyword: z.string().trim().max(MAX_FILE_NAME_LENGTH).optional(),
  bizType: z.enum(MANAGED_FILE_BIZ_TYPE_VALUES).optional(),
  fileType: z.enum(ALLOWED_UPLOAD_EXTENSIONS).optional(),
  associationStatus: z.enum(FILE_ASSOCIATION_STATUS_VALUES).optional(),
  startAt: z.iso.datetime({ offset: true }).optional(),
  endBefore: z.iso.datetime({ offset: true }).optional(),
  sortBy: z.literal("createdAt").default("createdAt"),
  sortOrder: sortOrderSchema.default("desc"),
});

const managedFileSchema = z.object({
  id: z.number().int().positive(),
  bizType: z.enum(MANAGED_FILE_BIZ_TYPE_VALUES),
  expiresAt: z.string().nullable(),
  originalName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  uploaderName: z.string(),
  uploaderArchived: z.boolean(),
  createdAt: z.string(),
  associationStatus: z.enum(FILE_ASSOCIATION_STATUS_VALUES),
  canDownload: z.boolean(),
  canDelete: z.boolean(),
});

export const fileDeletionSchema = managedFileSchema.pick({ id: true }).openapi("FileDeletion");

const fileReferenceSchema = z.object({ entityName: z.string(), recordNo: z.string() });

export const fileListItemSchema = managedFileSchema
  .extend({ reference: fileReferenceSchema.nullable() })
  .openapi("FileListItem");

export const fileDetailSchema = managedFileSchema
  .extend({
    deptName: z.string(),
    referenceCount: z.number().int().nonnegative(),
    references: z.array(
      fileReferenceSchema.extend({
        fieldName: z.string(),
        detailPath: z.enum(ATTACHMENT_DETAIL_PATHS),
      }),
    ),
  })
  .openapi("FileDetail");

export const listFilesResponseSchema = z
  .object({
    items: z.array(fileListItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .openapi("ListFilesResponse");

export type ListFilesQuery = z.infer<typeof listFilesQuerySchema>;
export type ListFilesResponse = z.infer<typeof listFilesResponseSchema>;
export type FileDetail = z.infer<typeof fileDetailSchema>;

export const filePreviewUrlResponseSchema = z
  .object({ previewUrl: z.url() })
  .openapi("FilePreviewUrlResponse");

export const fileDownloadUrlResponseSchema = z
  .object({
    fileId: z.number().int().positive(),
    fileName: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    downloadUrl: z.url(),
    expiresInSeconds: z.number().int().positive(),
    expiresAt: z.string(),
  })
  .openapi("FileDownloadUrlResponse");

export type PresignUploadBody = z.infer<typeof presignUploadBodySchema>;
export type PresignUploadResponseDto = z.infer<typeof presignUploadResponseSchema>;
export type FileItemDto = z.infer<typeof fileItemSchema>;
export type FileDownloadUrlResponseDto = z.infer<typeof fileDownloadUrlResponseSchema>;
