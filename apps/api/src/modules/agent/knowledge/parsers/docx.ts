import { unzipSync } from "fflate";
import { SaxesParser, type SaxesTagNS } from "saxes";

import { inspectZipArchiveSafety } from "../../../excel/import";
import { DocumentError } from "../../attachments/media/office";
import type { Block } from "./types";

const namespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);
const decoder = new TextDecoder("utf-8", { fatal: true });

function wordParser() {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw new DocumentError();
  });
  return parser;
}

function attribute(tag: SaxesTagNS, name = "val") {
  return Object.values(tag.attributes).find((a) => a.local === name)?.value ?? "";
}

function headingLevel(name: string) {
  return Number(/^(?:heading|标题)\s*([1-9])$/i.exec(name.trim())?.[1] ?? 0);
}

function outlineLevel(value: string) {
  return /^[0-8]$/.test(value) ? Number(value) + 1 : 0;
}

function headingStyles(xml?: Uint8Array) {
  const levels = new Map<string, number>();
  if (!xml) return levels;
  const parser = wordParser();
  let id = "";
  parser.on("opentag", (tag) => {
    if (!namespaces.has(tag.uri)) return;
    if (tag.local === "style") id = attribute(tag, "styleId");
    if (!id) return;
    if (tag.local === "name" || tag.local === "outlineLvl") {
      const value = attribute(tag);
      const level = tag.local === "name" ? headingLevel(value) : outlineLevel(value);
      if (level) levels.set(id, level);
    }
  });
  parser.on("closetag", ({ uri, local }) => {
    if (namespaces.has(uri) && local === "style") id = "";
  });
  parser.write(decoder.decode(xml)).close();
  return levels;
}

type Table = Extract<Block, { type: "table" }>;
type Paragraph = { text: string; level: number; list: boolean };

export function docxBlocks(bytes: Buffer) {
  inspectZipArchiveSafety(bytes);
  const parts = unzipSync(bytes, {
    filter: ({ name }) => name === "word/document.xml" || name === "word/styles.xml",
  });
  const xml = parts["word/document.xml"];
  if (!xml) throw new DocumentError();
  const styles = headingStyles(parts["word/styles.xml"]);
  const blocks: Block[] = [];
  const parser = wordParser();
  // A text box can open its own paragraph before the surrounding run resumes.
  const paragraphs: Paragraph[] = [];
  const tables: { table: Table; cell: string[] }[] = [];
  let position = 0;
  let collecting = false;
  parser.on("opentag", (tag) => {
    if (!namespaces.has(tag.uri)) return;
    const current = tables.at(-1);
    const paragraph = paragraphs.at(-1);
    switch (tag.local) {
      case "tbl":
        tables.push({
          table: {
            type: "table",
            rows: [],
            positions: [],
            location: { unit: "paragraph", start: position + 1, end: position + 1 },
          },
          cell: [],
        });
        break;
      case "tr":
        current?.table.rows.push([]);
        current?.table.positions!.push(position + 1);
        break;
      case "tc":
        if (current) current.cell = [];
        break;
      case "p":
        paragraphs.push({ text: "", level: 0, list: false });
        break;
      case "numPr":
        if (paragraph) paragraph.list = true;
        break;
      case "pStyle": {
        const id = attribute(tag);
        if (paragraph) paragraph.level = styles.get(id) ?? headingLevel(id);
        break;
      }
      case "outlineLvl":
        if (paragraph) paragraph.level = outlineLevel(attribute(tag));
        break;
      case "t":
        collecting = true;
        break;
      case "tab":
        if (paragraph) paragraph.text += "\t";
        break;
      case "br":
      case "cr":
        if (paragraph) paragraph.text += "\n";
        break;
    }
  });
  parser.on("text", (value) => {
    const paragraph = paragraphs.at(-1);
    if (collecting && paragraph) paragraph.text += value;
  });
  parser.on("closetag", ({ uri, local }) => {
    if (!namespaces.has(uri)) return;
    const current = tables.at(-1);
    if (local === "t") collecting = false;
    if (local === "p") {
      const { text, level, list } = paragraphs.pop()!;
      position++;
      const location = { unit: "paragraph" as const, start: position, end: position };
      if (current) current.cell.push(text);
      else if (level) blocks.push({ type: "heading", text, title: text, level, location });
      else blocks.push({ type: list ? "list" : "paragraph", text, location });
    }
    if (local === "tc" && current) current.table.rows.at(-1)?.push(current.cell.join("\n"));
    if (local === "tbl") {
      const { table } = tables.pop()!;
      if (!table.rows.length) return;
      table.location.end = Math.max(table.location.start, position);
      const parent = tables.at(-1);
      // Markdown cells cannot contain a second table. Preserve its row order
      // within the enclosing cell instead of publishing it out of context.
      if (parent) {
        for (const row of table.rows) parent.cell.push(row.join("\t"));
      } else blocks.push(table);
    }
  });
  parser.write(decoder.decode(xml)).close();
  return blocks;
}
