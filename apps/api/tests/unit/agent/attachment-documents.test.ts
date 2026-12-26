import { Readable } from "node:stream";

import ExcelJS from "exceljs";
import { zipSync } from "fflate";
import { expect, it } from "vitest";

import {
  initialTexts,
  queryDocument,
  readDocument,
} from "../../../src/modules/agent/attachments/media/documents";

const signal = new AbortController().signal;

function source(mimeType: string, content: Uint8Array, chunkSize = 10) {
  const file = { mimeType, sizeBytes: content.length, objectKey: "submitted-file" };
  function* chunks() {
    for (let i = 0; i < content.length; i += chunkSize) yield content.subarray(i, i + chunkSize);
  }
  return [{ readObject: async () => Readable.from(chunks()) }, file, signal] as const;
}

it("decodes across UTF-8 and quoted record boundaries without counting a trailing line break as an extra CSV row", async () => {
  const rows = ["商品,单价", '"北\r\n京",3', '"上海",4', '"青岛",5'];
  const input = source("text/csv", Buffer.from("\uFEFF" + rows.join("\r\n") + "\r\n"), 1);
  const overview = await readDocument(...input, 1000);
  expect(JSON.parse(overview.directory)).toMatchObject({
    sheets: [{ name: "CSV", columns: ["商品", "单价"], rows: 4, lastRow: 4 }],
  });
  const page = await queryDocument(
    ...input,
    { fileId: 1, filters: [{ column: 2, op: "gte", value: 3 }], columns: ["商品"], limit: 2 },
    8000,
  );
  expect(page.location).toMatchObject({
    positions: [2, 3],
    next: { position: 4, offset: 0 },
    complete: false,
  });
  expect(page.text).toContain("北\\r\\n京");
  const next = await queryDocument(...input, { fileId: 1, ...page.location.next }, 8000);
  expect(next.location).toMatchObject({ positions: [4], complete: true });
  expect(next.text).toContain("青岛");
});

it("applies the cell limit to decoded characters and rejects malformed UTF-8 past the visible sample", async () => {
  const csv = (count: number) =>
    source("text/csv", Buffer.from("icon\n" + "🌳".repeat(count)), 257);
  await expect(readDocument(...csv(2000), 12000)).resolves.toMatchObject({
    inline: expect.stringContaining("🌳"),
  });
  await expect(readDocument(...csv(2001), 12000)).rejects.toMatchObject({ code: "CELL_LIMIT" });
  const invalid = source(
    "text/plain",
    Buffer.concat([Buffer.alloc(70_000, 97), Buffer.from([0xc0])]),
    4096,
  );
  await expect(readDocument(...invalid, 12000)).rejects.toMatchObject({ code: "INVALID_DOCUMENT" });
});

it("preserves sparse column positions within the limit and rejects XFD", async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Table");
  const read = async () =>
    readDocument(
      ...source(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Buffer.from(await book.xlsx.writeBuffer()),
        65536,
      ),
      12000,
    );
  sheet.getCell("C1").value = "third";
  expect(JSON.parse((await read()).directory).sheets[0].columns).toEqual(["", "", "third"]);
  sheet.getCell("XFD2").value = "last";
  await expect(read()).rejects.toMatchObject({ code: "CHARACTER_LIMIT" });
});

it("limits CSV width and charges empty cells against the total character budget", async () => {
  const read = (csv: string) => readDocument(...source("text/csv", Buffer.from(csv), 65536), 12000);
  await expect(read(",".repeat(511))).resolves.toBeDefined();
  await expect(read(",".repeat(512))).rejects.toMatchObject({ code: "CHARACTER_LIMIT" });
  const full = ("a".repeat(2000) + "\n").repeat(5000);
  await expect(read(full + ",")).rejects.toMatchObject({ code: "CHARACTER_LIMIT" });
});

it("never resolves a document type declaration in the word processing part", async () => {
  const document = zipSync({ "word/document.xml": Buffer.from("<!DOCTYPE document><document/>") });
  const input = source(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    document,
  );
  await expect(readDocument(...input, 12000)).rejects.toMatchObject({ code: "INVALID_DOCUMENT" });
});

it("counts decoded text before removing line endings from the source coordinates", async () => {
  const bytes = Buffer.concat([Buffer.alloc(9_999_999, 97), Buffer.from("\r\n")]);
  const input = source("text/plain", bytes, 65536);
  await expect(readDocument(...input, 12000)).rejects.toMatchObject({ code: "CHARACTER_LIMIT" });
});

it("shares the five-row sample across all large tables without displacing another file's directory", async () => {
  const inputs = await Promise.all(
    ["north", "south"].map((label) =>
      readDocument(
        ...source("text/csv", Buffer.from(`${label},price\n` + "SAMPLE,1\n".repeat(2000)), 4096),
        12000,
      ),
    ),
  );
  const texts = initialTexts(inputs);
  expect(texts?.[0]).toContain("north");
  expect(texts?.[1]).toContain("south");
  expect(texts?.join("").match(/SAMPLE/g)).toHaveLength(5);
});
