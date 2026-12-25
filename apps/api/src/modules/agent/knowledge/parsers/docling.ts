import { z } from "zod";

import { markdownBlocks } from "./markdown";
import type { HttpParserAdapter } from "./types";

const pageBreak = "<!-- knowledge-page-break -->";
const response = z.object({
  status: z.literal("success"),
  document: z.object({ md_content: z.string() }),
});

export const docling: HttpParserAdapter = {
  supports: (mime) => mime === "application/pdf",
  applyAuth(headers, key) {
    headers.set("x-api-key", key);
  },
  path: "/v1/convert/file",
  body(file, pages) {
    const form = new FormData();
    form.set("files", file);
    form.set("to_formats", "md");
    form.set("do_ocr", "true");
    form.set("image_export_mode", "placeholder");
    form.set("md_page_break_placeholder", pageBreak);
    if (pages?.length) {
      form.append("page_range", String(Math.min(...pages)));
      form.append("page_range", String(Math.max(...pages)));
    }
    return form;
  },
  blocks(data, pages) {
    // Docling splits a contiguous range, including any text pages between scans.
    const first = pages?.length ? Math.min(...pages) : 1;
    return response
      .parse(data)
      .document.md_content.split(pageBreak)
      .flatMap((text, i) =>
        markdownBlocks(text.replaceAll("<!-- image -->", "").split(/\r?\n/), first + i),
      );
  },
};
