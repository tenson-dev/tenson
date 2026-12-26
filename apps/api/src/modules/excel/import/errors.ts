import type { MessageParams } from "@tenson/shared";
import { DEFAULT_LOCALE } from "@tenson/shared/i18n";

import { type ErrorMessageKey, localizeError } from "../../../lib/errors";

export type ExcelImportErrorCode =
  | "INVALID_FILE"
  | "FILE_TOO_LARGE"
  | "MISSING_HEADERS"
  | "INVALID_HEADERS"
  | "EMPTY_WORKBOOK"
  | "ROW_LIMIT_EXCEEDED"
  | "ROW_POSITION_EXCEEDED"
  | "ZIP_BOMB_LIMIT"
  | "MALFORMED_WORKBOOK";

export class ExcelImportError extends Error {
  readonly code: ExcelImportErrorCode;

  constructor(
    code: ExcelImportErrorCode,
    readonly messageKey: ErrorMessageKey,
    readonly messageParams?: MessageParams,
  ) {
    super(localizeError(DEFAULT_LOCALE, messageKey, messageParams));
    this.name = "ExcelImportError";
    this.code = code;
  }
}
