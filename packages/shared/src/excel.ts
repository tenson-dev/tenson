export const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const;

export const XLSX_ACCEPT_ATTRIBUTE = `.xlsx,${XLSX_MIME_TYPE}` as const;

export const DEFAULT_SYNC_EXPORT_MAX_ROWS = 5_000;
export const DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_MAX_IMPORT_ROWS = 5_000;

export interface UserImportRowError {
  readonly rowNumber: number;
  readonly field: string;
  readonly fieldLabel: string;
  readonly value: string;
  readonly message: string;
}

export interface UserImportSuccessResponse {
  readonly totalRows: number;
  readonly importedCount: number;
}

export interface UserImportValidationFailureResponse {
  readonly code: "IMPORT_VALIDATION_FAILED";
  readonly message: string;
  readonly totalRows: number;
  readonly failedRowCount: number;
  readonly importedCount: 0;
  readonly errorCount: number;
  readonly errors: readonly UserImportRowError[];
  readonly errorsTruncated: boolean;
  readonly errorReportFileId: number | null;
  readonly errorReportFileName: string | null;
}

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
  const normalizedMime = (input.mimeType ?? "").trim().toLowerCase().split(";")[0] ?? "";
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
import type { MessageReference, ValidationKey } from "./validation";
