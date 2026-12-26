import { MAX_IMPORT_ROW_POSITIONS } from "@tenson/shared";
import type ExcelJS from "exceljs";

import { ExcelImportError } from "./errors";
import {
  type StreamReadExcelOptions,
  DEFAULT_MAX_IMPORT_CELL_CHARS,
  DEFAULT_MAX_IMPORT_TOTAL_CHARS,
} from "./options";

export function normalizeExcelHeader(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/^[\s*]+|[\s*]+$/gu, "")
    .replace(/\((?:必填|必須|required)\)$/iu, "")
    .replace(/[\s*]+$/gu, "")
    .trim();
}

/**
 * Extracts a safe string representation from any ExcelJS cell value (primitive, richText, hyperlink, formula).
 */
export function extractExcelCellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const obj = value as {
      text?: unknown;
      result?: unknown;
      richText?: Array<{ text?: unknown }>;
    };
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
    }
    if (typeof obj.text === "string") {
      return obj.text;
    }
    if (obj.result !== undefined && obj.result !== null) {
      return extractExcelCellText(obj.result);
    }
  }
  return "";
}

export function requireHeaders(headerSet: ReadonlySet<string>, options: StreamReadExcelOptions) {
  const missing = options.requiredHeaders
    .filter((req) => !headerSet.has(req))
    .map((req) => options.headerLabels?.get(req) ?? req);
  if (missing.length > 0) {
    throw new ExcelImportError("MISSING_HEADERS", "errors.excelHeadersMissing", {
      columns: missing.join(options.locale === "en-US" ? ", " : "、"),
    });
  }
}

export function resolveHeaders(cells: string[], options: StreamReadExcelOptions) {
  const headers = cells.map((cell) => {
    const header = normalizeExcelHeader(cell);
    return options.headerAliases ? (options.headerAliases.get(header.toLowerCase()) ?? "") : header;
  });
  const headerSet = new Set<string>();
  for (const header of headers) {
    if (!header) continue;
    if (headerSet.has(header)) {
      throw new ExcelImportError("INVALID_HEADERS", "errors.excelHeadersDuplicate", {
        column: options.headerLabels?.get(header) ?? header,
      });
    }
    headerSet.add(header);
  }
  requireHeaders(headerSet, options);
  return headers;
}

export function checkRowPosition(rowNumber: number) {
  const lastRow = MAX_IMPORT_ROW_POSITIONS + 1;
  if (rowNumber > lastRow) {
    throw new ExcelImportError("ROW_POSITION_EXCEEDED", "errors.excelRowPositionExceeded", {
      lastRow,
    });
  }
}

export function createCellReader(options: StreamReadExcelOptions) {
  const maxCellChars = options.maxCellChars ?? DEFAULT_MAX_IMPORT_CELL_CHARS;
  const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_IMPORT_TOTAL_CHARS;
  let totalChars = 0;

  return ({ number: rowNumber, values: rawValues }: ExcelJS.Row) => {
    checkRowPosition(rowNumber);
    const cells: string[] = [];
    if (!Array.isArray(rawValues)) return cells;

    // ExcelJS 的列号从 1 开始；空白和辅助列也要按未经裁剪的文本计入工作表总量。
    for (let col = 1; col < rawValues.length; col += 1) {
      const text = extractExcelCellText(rawValues[col]);
      if (text.length > maxCellChars) {
        throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelCellTextLimit", {
          row: rowNumber,
          maxChars: maxCellChars,
        });
      }
      totalChars += text.length;
      if (totalChars > maxTotalChars) {
        throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelTextLimit");
      }
      cells.push(text.trim());
    }
    return cells;
  };
}
