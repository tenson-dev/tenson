import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";

import {
  DEFAULT_MAX_IMPORT_TOTAL_CHARS,
  DEFAULT_MAX_IMPORT_CELL_CHARS,
} from "../../../excel/import";
import type { ObjectStorageClient } from "../../../storage";
import {
  inspectDocument,
  isPresentation,
  documentUnit,
  DocumentError,
} from "../../attachments/media/documents";
import { MAX_TABLE_COLUMNS } from "../../attachments/media/office";
import { readPdfPages } from "../../attachments/media/pdf";
import { docxBlocks } from "./docx";
import { markdownBlocks } from "./markdown";
import {
  ParserFailure,
  type Block,
  type DocumentParser,
  type ParsedDocument,
  type ParserInput,
} from "./types";

export type { Block, DocumentParser, ParsedDocument, ParserInput } from "./types";
export { ParserFailure };

export async function readSource({ stream, file, signal }: ParserInput) {
  const bytes = await buffer(stream);
  signal.throwIfAborted();
  if (bytes.length !== file.sizeBytes) throw new DocumentError();
  return bytes;
}

export const DEFAULT_PARSER_TIMEOUT_MS = 300_000;
export const DEFAULT_PARSER_CONCURRENCY = 2;

export const builtinParser: DocumentParser = {
  async parse(input) {
    const { stream, file, signal } = input;
    if (input.strategy !== "fixed" && file.mimeType.endsWith(".wordprocessingml.document")) {
      return { blocks: docxBlocks(await readSource(input)) };
    }
    const markdown =
      input.strategy !== "fixed" &&
      (file.mimeType === "text/markdown" || /\.(?:md|markdown)$/i.test(file.originalName));
    const unit = isPresentation(file) ? "slide" : documentUnit(file);
    const lines: string[] = [];
    const blocks: Block[] = [];
    const pagesWithoutText: number[] = [];
    let sheet: string | undefined;
    let table: Extract<Block, { type: "table" }> | undefined;
    await inspectDocument({ readObject: async () => stream }, file, signal, {
      sheet(name) {
        sheet = name;
        table = undefined;
      },
      row(position, cells) {
        // CSV emits an empty cell for a blank record. Keep the source row
        // numbers, but do not give an empty row its own Markdown representation.
        if (!cells.length || (input.strategy !== "fixed" && !cells.some((cell) => cell.trim())))
          return;
        if (!table) {
          table = {
            type: "table",
            location: { unit: "row", start: position, end: position, sheet },
            rows: [],
            positions: [],
          };
          blocks.push(table);
        }
        table.rows.push(cells);
        table.positions!.push(position);
        table.location.end = position;
      },
      line(position, text) {
        if (markdown) lines.push(text);
        else if (unit === "page" && !text.trim()) pagesWithoutText.push(position);
        else
          blocks.push({
            type: "paragraph",
            text,
            location: { unit, start: position, end: position },
          });
      },
    });
    return { blocks: markdown ? markdownBlocks(lines) : blocks, pagesWithoutText };
  },
};

function checkBudget({ blocks }: ParsedDocument) {
  let total = 0;
  function charge(text: string, cell = false) {
    if (text.includes("\0")) throw new DocumentError();
    let length = 0;
    for (const _ of text) length++;
    if (cell && length > DEFAULT_MAX_IMPORT_CELL_CHARS) throw new DocumentError("CELL_LIMIT");
    total += Math.max(1, length);
    if (total > DEFAULT_MAX_IMPORT_TOTAL_CHARS) throw new DocumentError("CHARACTER_LIMIT");
  }
  for (const block of blocks) {
    if (block.type !== "table") charge(block.text);
    else
      for (const row of block.rows) {
        if (row.length > MAX_TABLE_COLUMNS) throw new DocumentError("CHARACTER_LIMIT");
        for (const cell of row) charge(cell, true);
      }
  }
}

function hasText(block: Block) {
  return block.type === "table"
    ? block.rows.some((row) => row.some((cell) => cell.trim()))
    : Boolean(block.text.trim());
}

function blocksForPages(blocks: Block[], pages: readonly number[]) {
  const required = new Set(pages);
  const lastPage = Math.max(...pages);
  const covered = new Set<number>();
  const recovered: Block[] = [];
  for (const block of blocks) {
    const { unit, start, end } = block.location;
    if (unit !== "page") continue;
    // A multi-page block counts toward every requested page it spans but
    // belongs in the merged document only once.
    const visible = hasText(block);
    let include = false;
    const last = Math.min(lastPage, end);
    for (let page = Math.max(1, start); page <= last; page++) {
      if (!required.has(page)) continue;
      include = true;
      if (visible) covered.add(page);
    }
    if (include) recovered.push(block);
  }
  if (covered.size !== required.size) throw new DocumentError();
  return recovered;
}

export async function parseDocument(
  storage: Pick<ObjectStorageClient, "readObject">,
  file: ParserInput["file"],
  signal: AbortSignal,
  parser?: DocumentParser,
  mode: "fallback" | "always" = "fallback",
  strategy: ParserInput["strategy"] = "structure",
): Promise<ParsedDocument> {
  const read = () => storage.readObject(file.objectKey, { signal, maxBytes: file.sizeBytes + 1 });
  const supported = parser && (parser.supports?.(file.mimeType) ?? true);
  let local: ParsedDocument | undefined;
  if (mode !== "always" || !supported) {
    await using stream = await read();
    local = await builtinParser.parse({ stream, file, signal, strategy });
    signal.throwIfAborted();
    checkBudget(local);
    if (!local.pagesWithoutText?.length) return local;
  }
  if (!parser || !supported) throw new ParserFailure("ocr_required");

  // Storage errors and invalid PDFs belong to the local parse stage. In always
  // mode the page count is needed to detect an omitted final page.
  await using source = await read();
  const bytes = await readSource({ stream: source, file, signal });
  const pages = local?.pagesWithoutText;
  let expected = pages;
  if (!local && file.mimeType === "application/pdf") {
    const facts = await readPdfPages(bytes, signal, undefined, { end: 0 });
    if (typeof facts === "string") throw new DocumentError(facts);
    expected = Array.from({ length: facts.pages }, (_, i) => i + 1);
  }

  await using stream = Readable.from(bytes);
  try {
    const remote = await parser.parse({ stream, file, signal, strategy, pages });
    signal.throwIfAborted();
    checkBudget(remote);
    if (!remote.blocks.some(hasText) || remote.pagesWithoutText?.length) throw new DocumentError();
    if (!expected) return remote;

    const recovered = blocksForPages(remote.blocks, expected);
    if (!local) return remote;
    const blocks = [...local.blocks, ...recovered].sort(
      (a, b) => a.location.start - b.location.start,
    );
    checkBudget({ blocks });
    return { blocks };
  } catch {
    throw new ParserFailure("parser_unavailable");
  }
}
