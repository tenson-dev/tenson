import { FILE_BIZ_TYPES } from "@tenson/shared";
import { parse as parseContentDisposition } from "content-disposition";
import { describe, expect, it } from "vitest";

import {
  buildAttachmentContentDisposition,
  generateObjectKey,
} from "../../../src/modules/storage/transport/s3";

describe("S3 object key generation and Content-Disposition formatting", () => {
  it("generates date-partitioned unguessable object keys with lowercased extension", () => {
    const fixedDate = new Date("2026-12-07T08:00:00.000Z");
    const key1 = generateObjectKey({
      bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
      extension: ".PNG",
      now: fixedDate,
    });
    const key2 = generateObjectKey({
      bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
      extension: "png",
      now: fixedDate,
    });

    expect(key1).toMatch(/^general_attachment\/2026\/12\/07\/[0-9a-f-]{36}\.png$/);
    expect(key2).toMatch(/^general_attachment\/2026\/12\/07\/[0-9a-f-]{36}\.png$/);
    expect(key1).not.toBe(key2);
  });

  it("formats RFC 5987 safe attachment Content-Disposition for Unicode and unsafe names", () => {
    const header = buildAttachmentContentDisposition("../../季度报告 (1).xlsx");
    expect(header).toContain('attachment; filename="____ (1).xlsx";');
    expect(header).toContain(
      "filename*=UTF-8''%E5%AD%A3%E5%BA%A6%E6%8A%A5%E5%91%8A%20%281%29.xlsx",
    );
  });

  it("keeps a usable extension in the download header when an emoji crosses the length limit", () => {
    const header = buildAttachmentContentDisposition("a".repeat(254) + "📄.pdf");
    expect(parseContentDisposition(header).parameters.filename).toBe("a".repeat(251) + ".pdf");
  });
});
