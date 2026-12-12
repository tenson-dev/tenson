import { z } from "zod";

import type { MessageReference, ValidationKey } from "./validation";

export const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const;

export const XLSX_ACCEPT_ATTRIBUTE = `.xlsx,${XLSX_MIME_TYPE}` as const;

export const DEFAULT_SYNC_EXPORT_MAX_ROWS = 5_000;
export const DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_MAX_IMPORT_ROWS = 5_000;
export const MAX_IMPORT_ROW_POSITIONS = 10_000;

export const MAX_IMPORT_BODY_SIZE_BYTES = 11 * 1024 * 1024; // 11 MiB including multipart framing
export const IMPORT_CONFLICT_POLICIES = ["error", "skip", "update"] as const;
export type ImportConflictPolicy = (typeof IMPORT_CONFLICT_POLICIES)[number];

const count = z.number().int().nonnegative();

export const importSuccessSchema = z.object({
  totalRows: count,
  importedCount: count,
  createdCount: count,
  updatedCount: count,
  skippedCount: count,
});

export const importRowErrorSchema = z.object({
  rowNumber: z.number().int().positive(),
  field: z.string(),
  fieldLabel: z.string(),
  value: z.string(),
  message: z.string(),
});

export const importValidationFailureSchema = z.object({
  code: z.literal("IMPORT_VALIDATION_FAILED"),
  message: z.string(),
  totalRows: count,
  failedRowCount: count,
  importedCount: z.literal(0),
  errorCount: count,
  errors: z.array(importRowErrorSchema),
  errorsTruncated: z.boolean(),
  errorReportFileId: z.number().int().positive().nullable(),
  errorReportFileName: z.string().nullable(),
  errorReportUploadFailed: z.boolean(),
});

export type ImportRowError = z.infer<typeof importRowErrorSchema>;
export type ImportSuccess = z.infer<typeof importSuccessSchema>;
export type ImportValidationFailure = z.infer<typeof importValidationFailureSchema>;

const ALLOWED_XLSX_MIME_TYPES = new Set<string>([
  XLSX_MIME_TYPE,
  "application/octet-stream",
  "application/zip",
  "application/x-zip-compressed",
]);

export type XlsxFileMetaErrorCode = "INVALID_FILE" | "FILE_TOO_LARGE";

export type XlsxFileMetaValidationResult =
  | { readonly ok: true }
  | ({
      readonly ok: false;
      readonly code: XlsxFileMetaErrorCode;
    } & MessageReference<ValidationKey>);

/**
 * Shared client & server pre-flight validation for uploaded `.xlsx` workbooks.
 */
export function validateXlsxFileMeta(input: {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly mimeType?: string;
  readonly maxSizeBytes?: number;
}): XlsxFileMetaValidationResult {
  const maxSizeBytes = input.maxSizeBytes ?? DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES;
  const trimmedName = input.fileName.trim();
  if (!trimmedName.toLowerCase().endsWith(".xlsx")) {
    return { ok: false, code: "INVALID_FILE", messageKey: "validation.xlsxExtension" };
  }
  const normalizedMime = input.mimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (normalizedMime.length > 0 && !ALLOWED_XLSX_MIME_TYPES.has(normalizedMime)) {
    return {
      ok: false,
      code: "INVALID_FILE",
      messageKey: "validation.xlsxMime",
      messageParams: { mime: normalizedMime },
    };
  }
  if (!Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, code: "INVALID_FILE", messageKey: "validation.xlsxEmpty" };
  }
  if (input.sizeBytes > maxSizeBytes) {
    const maxMb = Math.max(1, Math.round(maxSizeBytes / (1024 * 1024)));
    return {
      ok: false,
      code: "FILE_TOO_LARGE",
      messageKey: "validation.xlsxSizeLimit",
      messageParams: { maxMb },
    };
  }
  return { ok: true };
}
