import { z } from "zod";

import { tableRows } from "./html-table";
import type { Block, HttpParserAdapter } from "./types";

const response = z.object({
  results: z.record(z.string(), z.object({ content_list: z.string() })),
});
const content = z.array(
  z.object({
    page_idx: z.int().nonnegative(),
    type: z.string(),
    text: z.string().optional(),
    text_level: z.int().positive().optional(),
    table_body: z.string().optional(),
    list_items: z.array(z.string()).optional(),
  }),
);

export const mineru: HttpParserAdapter = {
  supports: (mime) => mime === "application/pdf",
  applyAuth(headers, key) {
    headers.set("authorization", "Bearer " + key);
  },
  path: "/file_parse",
  body(file, pages) {
    const form = new FormData();
    form.set("files", file);
    form.set("return_content_list", "true");
    form.set("return_md", "false");
    form.set("return_images", "false");
    if (pages?.length) {
      form.set("start_page_id", String(Math.min(...pages) - 1));
      form.set("end_page_id", String(Math.max(...pages) - 1));
    }
    return form;
  },
  blocks(data: unknown) {
    const [result] = Object.values(response.parse(data).results);
    const blocks: Block[] = [];
    for (const item of content.parse(JSON.parse(result!.content_list))) {
      const page = item.page_idx + 1;
      const location = { unit: "page" as const, start: page, end: page };
      if (item.type === "table" && item.table_body) {
        const rows = tableRows(item.table_body);
        if (rows.length) blocks.push({ type: "table", rows, location });
      } else if (item.type === "list" && item.list_items)
        blocks.push({ type: "list", text: item.list_items.join("\n"), location });
      else if (item.text) {
        if (item.text_level)
          blocks.push({
            type: "heading",
            text: item.text,
            title: item.text,
            level: item.text_level,
            location,
          });
        else
          blocks.push({
            type: item.type === "code" ? "code" : "paragraph",
            text: item.text,
            location,
          });
      }
    }
    return blocks;
  },
};
