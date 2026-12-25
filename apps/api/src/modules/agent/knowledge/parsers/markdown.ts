import type { KnowledgeLocation } from "@tenson/shared";

import type { Block } from "./types";

const fenceStart = /^ {0,3}(`{3,}|~{3,})/;
const atxHeading = /^ {0,3}(#{1,6})[ \t]+(.+)/;

function cells(line: string) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));
}

export function markdownBlocks(lines: string[], page?: number): Block[] {
  const blocks: Block[] = [];
  const location = (start: number, end = start): KnowledgeLocation =>
    page === undefined
      ? { unit: "line", start: start + 1, end: end + 1 }
      : { unit: "page", start: page, end: page };
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    const text = lines[i]!;
    const fence = fenceStart.exec(text)?.[1];
    if (fence) {
      const end = new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}\\s*$");
      while (i + 1 < lines.length && !end.test(lines[++i]!)) {
        /* Keep fenced headings and tables literal. */
      }
      blocks.push({
        type: "code",
        text: lines.slice(start, i + 1).join("\n"),
        location: location(start, i),
      });
      continue;
    }
    const heading = atxHeading.exec(text);
    if (heading) {
      blocks.push({
        type: "heading",
        text,
        title: heading[2]!.replace(/\s+#+\s*$/, "").trim(),
        level: heading[1]!.length,
        location: location(i),
      });
      continue;
    }
    const delimiter = lines[i + 1];
    if (
      text.includes("|") &&
      delimiter &&
      delimiter.includes("|") &&
      cells(delimiter).every((v) => /^:?-+:?$/.test(v))
    ) {
      const rows = [cells(text)];
      const positions = [i + 1];
      i++;
      while (lines[i + 1]?.includes("|")) {
        const next = lines[i + 1]!;
        if (atxHeading.test(next) || fenceStart.test(next)) break;
        rows.push(cells(next));
        i++;
        positions.push(i + 1);
      }
      blocks.push({
        type: "table",
        rows,
        positions: page === undefined ? positions : undefined,
        location: location(start, i),
      });
      continue;
    }
    blocks.push({
      type: /^\s*(?:[-+*]|\d+[.)])\s+/.test(text) ? "list" : "paragraph",
      text,
      location: location(i),
    });
  }
  return blocks;
}
