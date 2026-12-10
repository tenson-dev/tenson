import { z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";
import {
  CLIENT_UPLOAD_FILE_BIZ_TYPE_VALUES,
  FILE_BIZ_TYPE_VALUES,
  FILE_BIZ_TYPES,
  FILE_STATUS_VALUES,
} from "@workspace/shared";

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
    fileName: z.string().trim().min(1, validationMessage("validation.fileNameRequired")).max(255),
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
