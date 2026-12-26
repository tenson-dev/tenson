import { Readable } from "node:stream";

import { createCanvas, PDFDocument, type SKRSContext2D } from "@napi-rs/canvas";
import sharp from "sharp";
import { expect, it } from "vitest";

import {
  queryDocument,
  readDocument,
} from "../../../src/modules/agent/attachments/media/documents";
import { mapPdfImages, PDF_IMAGE_EDGE } from "../../../src/modules/agent/attachments/media/pdf";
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

it("paints the scan's shape on white, renders only cache misses and stops on cancellation", async () => {
  let reads = 0;
  const load = async () => {
    reads++;
    // Embed actual raster data so a renderer that drops the image and
    // returns a valid but blank WebP cannot pass this check.
    const scan = createCanvas(200, 200);
    scan.getContext("2d").fillRect(10, 175, 50, 10);
    const pdf = new PDFDocument();
    for (let i = 0; i < 3; i++) {
      // beginPage returns the native context but declares only its standard subset.
      const context = pdf.beginPage(200, 200) as SKRSContext2D;
      context.drawImage(scan, 0, 0);
      pdf.endPage();
    }
    return pdf.close();
  };
  const cached = Buffer.from("cached");
  const pages = await mapPdfImages([1, 2, 3], load, signal, async (page, render) =>
    page === 1 ? cached : render(),
  );
  expect(reads).toBe(1);
  expect(pages[0]).toBe(cached);
  const image = sharp(pages[1]!);
  expect(await image.metadata()).toMatchObject({
    format: "webp",
    width: PDF_IMAGE_EDGE,
    height: PDF_IMAGE_EDGE,
  });
  const pixel = (x: number, y: number) =>
    image.clone().extract({ left: x, top: y, width: 1, height: 1 }).greyscale().raw().toBuffer();
  expect((await pixel(200, 1382))[0]).toBeLessThan(10);
  expect((await pixel(200, 200))[0]).toBeGreaterThan(245);
  const abort = new AbortController();
  await expect(
    mapPdfImages([1, 2], load, abort.signal, async () => {
      abort.abort();
      return cached;
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(reads).toBe(1);
});
