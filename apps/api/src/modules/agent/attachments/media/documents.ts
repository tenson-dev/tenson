import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";

import { attachmentPage, type AttachmentQuery, redactChatText } from "@tenson/agent/server";
import type { schema } from "@tenson/db";
import { agentDocumentKind } from "@tenson/shared";
import Papa from "papaparse";

import {
  DEFAULT_MAX_IMPORT_CELL_CHARS,
  DEFAULT_MAX_IMPORT_TOTAL_CHARS,
  ExcelImportError,
} from "../../../excel/import";
import type { ObjectStorageClient } from "../../../storage/transport/s3";
import { DocumentError, type DocumentSink, MAX_TABLE_COLUMNS, streamOffice } from "./office";
import { readPdfPages } from "./pdf";

export const INLINE_CHARACTERS = 12_000;
const SAMPLE_ROWS = 5;

export { DocumentError };

async function* decodeText(input: Readable, size: number, onText?: (value: string) => void) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let buffer = "";
  for await (const chunk of input) {
    bytes += chunk.length;
    const value = decoder.decode(chunk, { stream: true });
    if (value.includes("\0")) throw new DocumentError();
    onText?.(value);
    // Papa Parse infers the record separator from its first chunk. Group
    // small network chunks so CRLF and multibyte headers are available together.
    buffer += value;
    if (buffer.length >= 64 * 1024 && !buffer.endsWith("\r")) {
      yield buffer;
      buffer = "";
    }
  }
  if (bytes !== size) throw new DocumentError();
  yield buffer + decoder.decode();
}

async function streamCsv(input: Readable, row: (position: number, cells: string[]) => void) {
  let position = 0;
  await new Promise<void>((resolve, reject) => {
    Papa.parse<string[]>(input, {
      delimiter: ",",
      dynamicTyping: false,
      step({ data, errors }, parser) {
        try {
          if (errors.length) throw new DocumentError();
          row(++position, data);
        } catch (error) {
          reject(error);
          parser.abort();
          input.destroy();
        }
      },
      error: reject,
      complete: () => resolve(),
    });
  });
}

type DocumentFile = Pick<schema.FileRow, "mimeType" | "objectKey" | "sizeBytes">;

export function isPresentation(file: DocumentFile) {
  return (
    file.mimeType === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  );
}
export function documentUnit(file: DocumentFile) {
  if (file.mimeType === "application/pdf") return "page";

  const kind = agentDocumentKind(file.mimeType);
  return kind === "table" ? "row" : kind === "document" ? "paragraph" : "line";
}

export async function inspectDocument(
  storage: Pick<ObjectStorageClient, "readObject">,
  file: DocumentFile,
  signal: AbortSignal,
  visitor: DocumentSink,
  range?: AttachmentQuery,
) {
  const kind = agentDocumentKind(file.mimeType);
  let characters = 0;
  function charge(value: string, cell: boolean) {
    let length = value.length;
    if (/[\uD800-\uDBFF]/.test(value)) {
      length = 0;
      for (const _ of value) length++;
    }
    if (cell && length > DEFAULT_MAX_IMPORT_CELL_CHARS) throw new DocumentError("CELL_LIMIT");
    characters += cell ? Math.max(1, length) : length;
    if (characters > DEFAULT_MAX_IMPORT_TOTAL_CHARS) throw new DocumentError("CHARACTER_LIMIT");
  }
  function line(position: number, value: string) {
    charge(value, false);
    visitor.line(position, value);
  }
  function row(position: number, cells: string[]) {
    if (cells.length > MAX_TABLE_COLUMNS) throw new DocumentError("CHARACTER_LIMIT");
    for (const cell of cells) charge(cell, true);
    visitor.row(position, cells);
  }
  const sheet = (name: string) => visitor.sheet(name);
  signal.throwIfAborted();
  const raw = await storage.readObject(file.objectKey, { signal, maxBytes: file.sizeBytes + 1 });
  try {
    if (file.mimeType === "application/pdf") {
      const bytes = await buffer(raw);
      if (bytes.length !== file.sizeBytes) throw new DocumentError();
      const result = await readPdfPages(
        bytes,
        signal,
        (position, value) => visitor.line(position, value),
        range,
      );
      if (typeof result === "string") throw new DocumentError(result);
    } else if (isPresentation(file)) {
      await streamOffice(raw, file.sizeBytes, "presentation", { sheet, row, line }, signal);
    } else if (kind !== "text" && file.mimeType !== "text/csv") {
      await streamOffice(raw, file.sizeBytes, kind, { sheet, row, line }, signal);
    } else {
      // Plain text is charged before readline strips record separators. Tables
      // are charged by decoded cells, independently of CSV quoting and commas.
      const stream = Readable.from(
        decodeText(
          raw,
          file.sizeBytes,
          kind === "text" ? (value) => charge(value, false) : undefined,
        ),
      );
      if (kind === "table") {
        sheet("CSV");
        await streamCsv(stream, row);
      } else {
        const lines = createInterface({ input: stream, crlfDelay: Infinity });
        let position = 0;
        for await (const value of lines) visitor.line(++position, value);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof DocumentError) throw error;
    if (error instanceof ExcelImportError && error.code === "ZIP_BOMB_LIMIT")
      throw new DocumentError(
        error.messageKey === "errors.excelArchiveEntriesExceeded"
          ? "ARCHIVE_ENTRY_LIMIT"
          : "ARCHIVE_SIZE_LIMIT",
      );
    throw new DocumentError();
  } finally {
    raw.destroy();
  }
}

interface Sheet {
  sheet: number;
  name: string;
  columns: string[];
  rows: number;
  headerRow?: number;
  lastRow?: number;
}

function createSheet(name: string, index: number): Sheet {
  return { sheet: index, name: redactChatText(name), columns: [], rows: 0 };
}

function countRow(sheet: Sheet, position: number, cells: string[]) {
  sheet.rows++;
  sheet.lastRow = position;
  if (sheet.rows === 1) {
    sheet.headerRow = position;
    sheet.columns = cells.map(redactChatText);
  }
}

// The whole source is inspected even after the inline limit. A directory and
// its bounded examples never imply that the model has seen every source row.
export async function readDocument(
  storage: Pick<ObjectStorageClient, "readObject">,
  file: DocumentFile,
  signal: AbortSignal,
  limit: number,
) {
  const unit = documentUnit(file);
  let count = 0;
  const pagesWithoutText: number[] = [];
  let text = "";
  let inline = true;
  const sheets: Sheet[] = [];
  const samples: string[] = [];
  let sampleSize = 0;
  function append(record: string) {
    if (!inline) return;
    if (text.length + record.length + 1 > limit) {
      inline = false;
      text = "";
    } else text += record + "\n";
  }
  await inspectDocument(storage, file, signal, {
    sheet(name) {
      const sheet = createSheet(name, sheets.length + 1);
      sheets.push(sheet);
      append(JSON.stringify({ sheet: sheet.sheet, name: sheet.name }));
    },
    line(position, value) {
      count++;
      if (unit === "page" && !value) {
        pagesWithoutText.push(position);
        return;
      }
      if (inline && value.length <= limit)
        append(JSON.stringify({ [unit]: position, text: redactChatText(value) }));
      else inline = false;
    },
    row(position, cells) {
      const sheet = sheets.at(-1)!;
      countRow(sheet, position, cells);
      if (!inline && samples.length === SAMPLE_ROWS) return;
      const record = JSON.stringify({
        sheet: sheet.sheet,
        row: position,
        cells: cells.map(redactChatText),
      });
      if (sheet.rows > 1 && samples.length < SAMPLE_ROWS && sampleSize + record.length < limit) {
        samples.push(record);
        sampleSize += record.length + 1;
      }
      append(record);
    },
  });
  if (!sheets.length && !count) throw new DocumentError();
  const missing = pagesWithoutText.length ? { pagesWithoutText } : undefined;
  if (missing) append(JSON.stringify(missing));
  const directory = JSON.stringify({
    ...missing,
    unit,
    complete: false,
    ...(sheets.length ? { sheets } : { count }),
  });
  return { inline: inline ? text : undefined, directory, samples };
}

type Overview = Awaited<ReturnType<typeof readDocument>>;
export function initialTexts(documents: Overview[], limit = INLINE_CHARACTERS) {
  const result = documents.map((item) => item.inline ?? item.directory);
  let remaining = limit - result.reduce((sum, text) => sum + text.length, 0);
  // Reserve a usable directory for every file before spending the remaining
  // space on examples. A large first file cannot crowd out a smaller source.
  const savings = documents
    .map(({ inline, directory }, index) => ({
      index,
      directory,
      saved: (inline?.length ?? 0) - directory.length,
    }))
    .sort((a, b) => b.saved - a.saved);
  for (const { index, directory, saved } of savings) {
    if (remaining >= 0 || saved <= 0) break;
    result[index] = directory;
    remaining += saved;
  }
  if (remaining < 0) return;
  const large = documents.flatMap(({ directory, samples }, index) =>
    result[index] === directory ? [{ index, samples }] : [],
  );
  let rows = 0;
  for (let i = 0; i < SAMPLE_ROWS; i++) {
    for (const { index, samples } of large) {
      const sample = samples[i];
      if (!sample || sample.length + 1 > remaining) continue;
      result[index] += "\n" + sample;
      remaining -= sample.length + 1;
      if (++rows === SAMPLE_ROWS) return result;
    }
  }
  return result;
}

function match(value: string, filter: NonNullable<AttachmentQuery["filters"]>[number]) {
  if (filter.op === "contains") return value.includes(String(filter.value));
  if (filter.op === "eq") return value === String(filter.value);
  if (!value.trim() || !String(filter.value).trim()) return false;
  const left = Number(value),
    right = Number(filter.value);
  switch (filter.op) {
    case "gt":
      return left > right;
    case "gte":
      return left >= right;
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
  }
}

export async function queryDocument(
  storage: Pick<ObjectStorageClient, "readObject">,
  file: DocumentFile,
  signal: AbortSignal,
  query: AttachmentQuery,
  limit: number,
) {
  const directory = query.view === "sheets";
  const unit = documentUnit(file);
  const page = attachmentPage(directory ? "sheet" : unit, query, limit);
  const sheets: Sheet[] = [];
  const inRange = (position: number) =>
    position >= (query.position ?? 1) && position <= (query.end ?? Infinity) && !page.location.next;
  if (
    (unit !== "row" && (directory || query.sheet || query.columns || query.filters)) ||
    (query.end && query.end < (query.position ?? 1))
  ) {
    throw new DocumentError();
  }
  await inspectDocument(
    storage,
    file,
    signal,
    {
      sheet(name) {
        const sheet = createSheet(name, sheets.length + 1);
        sheets.push(sheet);
        if (!directory && ((query.sheet ?? 1) === sheet.sheet || query.sheet === sheet.name))
          page.location.sheet = sheet.sheet;
      },
      line(position, value) {
        if (!inRange(position)) return;
        const safe = redactChatText(value);
        if (query.keyword && !safe.includes(query.keyword)) return;
        page.add(
          position,
          JSON.stringify(
            unit === "page" && !safe
              ? { page: position, noTextLayer: true }
              : { [unit]: position, text: safe },
          ),
        );
      },
      row(position, cells) {
        const sheet = sheets.at(-1)!;
        countRow(sheet, position, cells);
        if (sheet.sheet !== page.location.sheet || !inRange(position)) return;
        const values = cells.map(redactChatText);
        if (query.keyword && !values.some((cell) => cell.includes(query.keyword!))) return;
        function field(column: number | string) {
          const index = typeof column === "number" ? column - 1 : sheet.columns.indexOf(column);
          if (index < 0) throw new DocumentError();
          return values[index] ?? "";
        }
        if (query.filters?.some((filter) => !match(field(filter.column), filter))) return;
        page.add(
          position,
          JSON.stringify({ row: position, cells: query.columns?.map(field) ?? values }),
        );
      },
    },
    query,
  );
  if (directory) {
    for (const sheet of sheets) {
      if (inRange(sheet.sheet)) page.add(sheet.sheet, JSON.stringify(sheet));
    }
  } else if (unit === "row" && !page.location.sheet) throw new DocumentError();
  return page.finish();
}
