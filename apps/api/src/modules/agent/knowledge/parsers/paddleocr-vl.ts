import { z } from "zod";

import { tableRows } from "./html-table";
import { markdownBlocks } from "./markdown";
import type { Block, HttpParserAdapter } from "./types";

const response = z.object({
  errorCode: z.literal(0),
  result: z.object({
    layoutParsingResults: z.array(z.object({ markdown: z.object({ text: z.string() }) })),
  }),
});

function pageBlocks(text: string, page: number) {
  const blocks: Block[] = [];
  function markdown(fragment: string) {
    const content = fragment.replace(/^\r?\n|\r?\n$/g, "");
    if (content.trim()) blocks.push(...markdownBlocks(content.split(/\r?\n/), page));
  }
  let offset = 0;
  for (const table of text.matchAll(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi)) {
    markdown(text.slice(offset, table.index));
    const rows = tableRows(table[0]);
    if (rows.length)
      blocks.push({ type: "table", rows, location: { unit: "page", start: page, end: page } });
    offset = table.index + table[0].length;
  }
  markdown(text.slice(offset));
  return blocks;
}

export const paddleOcrVl: HttpParserAdapter = {
  supports: (mime) => mime === "application/pdf",
  applyAuth(headers, key) {
    headers.set("authorization", "Bearer " + key);
  },
  path: "/layout-parsing",
  async body(file: File) {
    return JSON.stringify({
      file: Buffer.from(await file.arrayBuffer()).toString("base64"),
      fileType: 0,
      visualize: false,
      returnImages: false,
    });
  },
  blocks(data: unknown) {
    return response
      .parse(data)
      .result.layoutParsingResults.flatMap(({ markdown }, i) => pageBlocks(markdown.text, i + 1));
  },
};
