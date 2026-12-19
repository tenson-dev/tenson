import { Readable } from "node:stream";

import { expect, it } from "vitest";

import { queryDocument, readDocument } from "../../../src/modules/agent/attachments/documents";
import { samplePdf } from "../../support/pdf";

const signal = new AbortController().signal;
function source(pages: number, textPages: number[]) {
  const data = samplePdf(pages, textPages);
  const file = { mimeType: "application/pdf", sizeBytes: data.length, objectKey: "submitted" };
  return [{ readObject: async () => Readable.from(data) }, file, signal] as const;
}

it("distinguishes CJK text from image-only pages and keeps original PDF coordinates", async () => {
  const input = source(5, [1, 4, 5]);
  const summary = await readDocument(...input, 12_000);
  expect(JSON.parse(summary.directory)).toMatchObject({
    unit: "page",
    count: 5,
    complete: false,
    pagesWithoutText: [2, 3],
  });
  expect(summary.inline).toContain('"pagesWithoutText":[2,3]');
  expect(summary.inline).toContain('"page":4,"text":"中文测试4"');
  const page = await queryDocument(
    ...input,
    { fileId: 1, position: 2, end: 4, keyword: "测试" },
    8000,
  );
  expect(page.location).toMatchObject({ unit: "page", positions: [4], complete: true });
  expect(page.text).toContain("中文测试4");
  const missing = await queryDocument(...input, { fileId: 1, position: 2, end: 2 }, 8000);
  expect(missing.text).toContain('"noTextLayer":true');
});
