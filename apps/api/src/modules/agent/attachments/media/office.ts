import { createReadStream, createWriteStream } from "node:fs";
import { mkdtempDisposable, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { InvalidAttachment } from "@tenson/shared";
import ExcelJS from "exceljs";
import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import { SaxesParser } from "saxes";

import {
  extractExcelCellText,
  inspectZipArchiveFile,
  reorderZipArchiveFileForStreaming,
} from "../../../excel/import";

export const MAX_TABLE_COLUMNS = 512;

export class DocumentError extends Error {
  constructor(readonly code: InvalidAttachment["code"] = "INVALID_DOCUMENT") {
    super(code);
  }
}

export interface DocumentSink {
  sheet(name: string): void;
  row(position: number, cells: string[]): void;
  line(position: number, value: string): void;
}

async function streamWorkbook(path: string, sink: DocumentSink, signal: AbortSignal) {
  const input = createReadStream(path, { signal });
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(input, {
    entries: "emit",
    sharedStrings: "cache",
    worksheets: "emit",
    hyperlinks: "ignore",
  });
  try {
    for await (const sheet of reader) {
      if (!("name" in sheet) || typeof sheet.name !== "string")
        throw new Error("Missing worksheet");
      sink.sheet(sheet.name);
      for await (const row of sheet) {
        signal.throwIfAborted();
        const cells: string[] = [];
        // ExcelJS returns stored values only. Formula cells without a cached
        // result stay empty and the link target never becomes data.
        row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
          if (colNumber > MAX_TABLE_COLUMNS) throw new DocumentError("CHARACTER_LIMIT");
          while (cells.length < colNumber - 1) cells.push("");
          cells.push(extractExcelCellText(cell.value));
        });
        sink.row(row.number, cells);
      }
    }
  } finally {
    input.destroy();
  }
}

const wordNamespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);

const drawingNamespaces = new Set([
  "http://schemas.openxmlformats.org/drawingml/2006/main",
  "http://purl.oclc.org/ooxml/drawingml/main",
]);

async function streamParagraphs(
  path: string,
  sink: DocumentSink,
  signal: AbortSignal,
  presentation: boolean,
) {
  const namespaces = presentation ? drawingNamespaces : wordNamespaces;
  const parts = new Set<number>();
  const slides = new Map<number, string>();
  const unzip = new Unzip((entry) => {
    const part = presentation
      ? Number(/^ppt\/slides\/slide([1-9]\d*)\.xml$/.exec(entry.name)?.[1])
      : Number(entry.name === "word/document.xml");
    if (!part) return;
    if (parts.has(part)) throw new Error("Duplicate document part");
    parts.add(part);
    const parser = new SaxesParser({ xmlns: true });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    let position = 0;
    let collecting = false;
    parser.on("doctype", () => {
      throw new Error("Unsupported document type");
    });
    parser.on("opentag", ({ uri, local }) => {
      if (!namespaces.has(uri)) return;
      if (local === "t") collecting = true;
      if (local === "tab") text += "\t";
      if (local === "br" || local === "cr") text += "\n";
    });
    parser.on("text", (value) => {
      if (collecting) text += value;
    });
    parser.on("closetag", ({ uri, local }) => {
      if (!namespaces.has(uri)) return;
      if (local === "t") collecting = false;
      if (local === "p") {
        if (presentation) text += "\n";
        else {
          sink.line(++position, text);
          text = "";
        }
      }
    });
    entry.ondata = (error, bytes, final) => {
      if (error) throw error;
      parser.write(decoder.decode(bytes, { stream: !final }));
      if (final) {
        parser.close();
        if (presentation) slides.set(part, text.trim());
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  for await (const chunk of createReadStream(path, { signal })) unzip.push(chunk);
  unzip.push(new Uint8Array(), true);
  if (!parts.size) throw new Error("Missing document part");
  // ZIP entry order is arbitrary. Keep each physical slide number as its source locator.
  for (const [number, text] of [...slides].sort(([a], [b]) => a - b)) sink.line(number, text);
}

export async function streamOffice(
  input: Readable,
  size: number,
  kind: "document" | "table" | "presentation",
  sink: DocumentSink,
  signal: AbortSignal,
) {
  await using dir = await mkdtempDisposable(join(tmpdir(), "agent-document-"));
  const source = join(dir.path, "original");
  await pipeline(input, createWriteStream(source), { signal });
  if ((await stat(source)).size !== size) throw new Error("Incomplete document");
  // Check actual expansion of every part, including relationships and media,
  // before any rich reader can allocate memory based on archive metadata.
  const facts = await inspectZipArchiveFile(source, { signal });
  signal.throwIfAborted();
  // Both readers must finish before the temporary directory is disposed.
  if (kind !== "table") {
    await streamParagraphs(source, sink, signal, kind === "presentation");
    return;
  }
  const ordered = join(dir.path, "ordered");
  if (facts.hasOutOfOrderWorkbookEntries)
    await reorderZipArchiveFileForStreaming(source, ordered, { signal });
  await streamWorkbook(facts.hasOutOfOrderWorkbookEntries ? ordered : source, sink, signal);
}
