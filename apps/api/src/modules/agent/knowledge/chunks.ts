import type { schema } from "@tenson/db";

import type { ObjectStorageClient } from "../../storage";
import {
  isPresentation,
  documentUnit,
  inspectDocument,
  DocumentError,
} from "../attachments/documents";

const MAX_WINDOWS = 10_000;

type Chunk = Pick<
  typeof schema.agentKnowledgeChunks.$inferSelect,
  "ordinal" | "content" | "location"
>;

export async function sliceDocument(
  storage: ObjectStorageClient,
  file: schema.FileRow,
  { chunkSize, chunkOverlap }: typeof schema.agentKnowledgeBases.$inferSelect,
  signal: AbortSignal,
) {
  const unit = isPresentation(file) ? "slide" : documentUnit(file);
  const chunks: Chunk[] = [];
  // Older Knowledge Bases may have been saved with a one-character stride.
  const effectiveOverlap = Math.min(chunkOverlap, Math.floor(chunkSize / 2));
  let windows = 0;
  let sheet: string | undefined;
  // Keep positions alongside Unicode code points so overlapping windows can
  // start in a different source record without splitting surrogate pairs.
  const window: { value: string; position: number }[] = [];
  function flush(retain = 0) {
    if (!window.length) return;
    // Whitespace consumes the same parsing budget even when no chunk is published.
    if (++windows > MAX_WINDOWS) throw new DocumentError("CHARACTER_LIMIT");
    if (window.some((c) => /\S/.test(c.value))) {
      const content = window.map((c) => c.value).join("");
      chunks.push({
        ordinal: chunks.length + 1,
        content,
        location: { unit, start: window[0]!.position, end: window.at(-1)!.position, sheet },
      });
    }
    if (retain) window.copyWithin(0, window.length - retain);
    window.length = retain;
  }
  function append(position: number, text: string) {
    let processed = 0;
    for (const value of text) {
      if (processed++ % 1024 === 0) signal.throwIfAborted();
      if (window.length === chunkSize) flush(effectiveOverlap);
      window.push({ value, position });
    }
  }
  function line(position: number, text: string) {
    if (window.length) append(position, "\n");
    append(position, text);
  }
  await inspectDocument(storage, file, signal, {
    sheet(name) {
      flush();
      sheet = name;
    },
    row(position, cells) {
      line(position, cells.join("\t"));
    },
    line,
  });
  flush();
  if (!chunks.length) throw new DocumentError();
  return chunks;
}
