import { expect, it } from "vitest";

import {
  attachmentPage,
  listAttachments,
  readAttachment,
} from "../../src/server/attachments/attachment-query";

it("accepts only bounded coordinates, fields and data filters on a submitted File", () => {
  const valid = {
    fileId: 2,
    sheet: "Quotes",
    columns: [1, "price"],
    filters: [{ column: 2, op: "gt", value: 3 }],
  };
  expect(readAttachment.parse(valid)).toEqual(valid);
  for (const extra of [
    { objectKey: "other" },
    { url: "https://example.invalid/" },
    { threadId: "foreign" },
    { script: "compute()" },
    { limit: 101 },
    { offset: -1 },
    { position: 0 },
    { filters: [{ column: 2, op: "gt", value: 3, code: "execute()" }] },
  ]) {
    expect(readAttachment.safeParse({ ...valid, ...extra }).success).toBe(false);
    expect(listAttachments.safeParse(extra).success).toBe(false);
  }
});

it("returns the first omitted row, keeps 100 complete matches, and does not invent a continuation at the character boundary", () => {
  const page = attachmentPage("row", {}, 8000);
  for (let i = 1; i <= 300; i++) page.add(i, "ok");
  const output = page.finish();
  expect(output.location.positions).toHaveLength(100);
  expect(output.location.next).toEqual({ position: 101, offset: 0 });
  const exact = attachmentPage("line", {}, 8000);
  exact.add(1, "x".repeat(8000));
  expect(exact.finish().location).toMatchObject({ complete: true, positions: [1] });
});

it("resumes within a long redacted paragraph without cutting Unicode surrogate pairs", () => {
  const record = "x".repeat(7999) + "🌳end";
  const first = attachmentPage("paragraph", {}, 8000);
  first.add(1, record);
  const { text, location } = first.finish();
  expect(location.next).toEqual({ position: 1, offset: 7999 });
  const second = attachmentPage("paragraph", location.next!, 8000);
  second.add(1, record);
  expect(text + second.finish().text).toBe(record + "\n");
});
