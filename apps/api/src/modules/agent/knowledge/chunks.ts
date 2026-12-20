import type { schema } from "@tenson/db";

import type { ObjectStorageClient } from "../../storage";
import {
  isPresentation,
  documentUnit,
  inspectDocument,
  DocumentError,
} from "../attachments/documents";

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
  let sheet: string | undefined;
  // Keep positions alongside Unicode code points so overlapping windows can
  // start in a different source record without splitting surrogate pairs.
  let window: { value: string; position: number }[] = [];
  function flush() {
    const content = window.map((c) => c.value).join("");
    if (content.trim()) {
      if (chunks.length >= 10000) throw new DocumentError("CHARACTER_LIMIT");
      chunks.push({
        ordinal: chunks.length + 1,
        content,
        location: { unit, start: window[0]!.position, end: window.at(-1)!.position, sheet },
      });
    }
    window = [];
  }
  function append(position: number, text: string) {
    for (const value of text) {
      if (window.length === chunkSize) {
        const overlap = window.slice(chunkSize - chunkOverlap);
        flush();
        window = overlap;
      }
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
