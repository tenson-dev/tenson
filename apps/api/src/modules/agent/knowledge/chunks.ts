import type { schema } from "@tenson/db";
import type { KnowledgeLocation } from "@tenson/shared";

import { DocumentError } from "../attachments/documents";
import type { Block, ParsedDocument } from "./parsers";

const MAX_WINDOWS = 10000;
type Options = Pick<
  typeof schema.agentKnowledgeBases.$inferSelect,
  "chunkSize" | "chunkOverlap" | "chunkStrategy" | "parentMaxChars"
>;
type Section = Pick<
  typeof schema.agentKnowledgeSections.$inferInsert,
  "ordinal" | "location" | "content" | "headingPath"
>;
type Piece = Section & { sectionOrdinal?: number };
type Table = Extract<Block, { type: "table" }>;

function renderRow(row: string[]) {
  const cells = row.map((cell) => cell.replaceAll("|", "\\|").replace(/\r?\n/g, "<br>"));
  return "| " + cells.join(" | ") + " |";
}

function* tableGroups(block: Table, limit: number, from = 1, to = block.rows.length) {
  if (!block.rows.length) return;
  const header = block.rows[0]!;
  const prefix = renderRow(header) + "\n" + renderRow(header.map(() => "---"));
  const prefixSize = Array.from(prefix).length;
  let start = from;
  let content = prefix;
  let length = prefixSize;
  function group(end: number) {
    const { location, positions } = block;
    return {
      content,
      from: start,
      to: end,
      location: {
        ...location,
        start: start === 1 ? location.start : (positions?.[start] ?? location.start),
        end: end === block.rows.length ? location.end : (positions?.[end - 1] ?? location.end),
      },
    };
  }
  // Each group needs its header and at least one whole data row, even when
  // that pair alone exceeds the window. Document and cell budgets apply upstream.
  for (let i = from; i < to; i++) {
    const line = "\n" + renderRow(block.rows[i]!);
    const size = Array.from(line).length;
    if (i > start && length + size > limit) {
      yield group(i);
      start = i;
      content = prefix;
      length = prefixSize;
    }
    content += line;
    length += size;
  }
  yield group(to);
}

export function chunkDocument({ blocks }: ParsedDocument, options: Options, signal: AbortSignal) {
  const { chunkSize, parentMaxChars, chunkStrategy } = options;
  const structured = chunkStrategy === "structure";
  // Old Knowledge Bases allowed a one-character stride.
  const overlap = Math.min(options.chunkOverlap, Math.floor(chunkSize / 2));
  const sections: Section[] = [];
  const pieces: Piece[] = [];
  let windows = 0;
  let headingPath: string[] = [];
  const headings = new Map<number, string>();
  const window: { ch: string; location: KnowledgeLocation }[] = [];
  function publish(content: string, location: KnowledgeLocation, sectionOrdinal?: number) {
    // Count whitespace too. Otherwise a blank prefix could bypass the work limit.
    if (++windows > MAX_WINDOWS) throw new DocumentError("CHARACTER_LIMIT");
    if (content.trim())
      pieces.push({ ordinal: pieces.length + 1, content, location, headingPath, sectionOrdinal });
  }
  function span(start: number, end: number) {
    const content = window
      .slice(start, end)
      .map((item) => item.ch)
      .join("");
    const location = { ...window[start]!.location, end: window[end - 1]!.location.end };
    return { content, location };
  }
  function flush(retain = 0) {
    if (!window.length) return;
    if (structured) {
      const parent = span(0, window.length);
      const ordinal = sections.length + 1;
      if (parent.content.trim()) sections.push({ ...parent, headingPath, ordinal });
      for (let i = 0; i < window.length; i += chunkSize - overlap) {
        const end = Math.min(i + chunkSize, window.length);
        const child = span(i, end);
        publish(child.content, child.location, ordinal);
        if (end === window.length) break;
      }
    } else {
      const child = span(0, window.length);
      publish(child.content, child.location);
    }
    window.splice(0, window.length - retain);
  }
  function append(text: string, location: KnowledgeLocation) {
    const last = window.at(-1)?.location;
    if (
      last &&
      (last.sheet !== location.sheet ||
        last.unit !== location.unit ||
        (structured &&
          (location.unit === "page" || location.unit === "slide") &&
          last.end !== location.start))
    )
      flush();
    const limit = structured ? parentMaxChars : chunkSize;
    // Prefer a block boundary when an intact paragraph fits in a fresh section.
    if (
      structured &&
      window.length &&
      window.length + 1 + text.length > limit &&
      text.length <= limit
    )
      flush();
    for (const ch of (window.length ? "\n" : "") + text) {
      if (window.length === limit) flush(structured ? 0 : overlap);
      window.push({ ch, location });
    }
  }

  for (const block of blocks) {
    signal.throwIfAborted();
    if (structured && block.type === "heading") {
      flush();
      for (const level of headings.keys()) if (level >= block.level) headings.delete(level);
      headings.set(block.level, block.title);
      headingPath = [...headings.values()];
    }
    if (block.type !== "table") {
      append(block.text, block.location);
      continue;
    }
    if (!structured) {
      for (const [i, row] of block.rows.entries()) {
        const position = block.positions?.[i] ?? block.location.start;
        append(row.join("\t"), { ...block.location, start: position, end: position });
      }
      continue;
    }
    flush();
    for (const parent of tableGroups(block, parentMaxChars)) {
      const ordinal = sections.length + 1;
      sections.push({ ordinal, headingPath, content: parent.content, location: parent.location });
      for (const child of tableGroups(block, chunkSize, parent.from, parent.to)) {
        publish(child.content, child.location, ordinal);
      }
    }
  }
  flush();
  if (!pieces.length) throw new DocumentError();
  return { sections, pieces };
}
