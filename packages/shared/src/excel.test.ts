import { describe, expect, it } from "vitest";

import { DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES, validateXlsxFileMeta } from "./excel";

describe("shared Excel I/O metadata validation", () => {
  it("accepts non-empty .xlsx files within the size limit and rejects invalid extensions, empty, or oversized files", () => {
    expect(validateXlsxFileMeta({ fileName: "users.xlsx", sizeBytes: 1024 })).toEqual({
      ok: true,
    });
    expect(validateXlsxFileMeta({ fileName: "USERS.XLSX", sizeBytes: 512 })).toEqual({
      ok: true,
    });

    expect(validateXlsxFileMeta({ fileName: "users.csv", sizeBytes: 100 })).toMatchObject({
      ok: false,
      code: "INVALID_FILE",
      messageKey: "validation.xlsxExtension",
    });
    expect(validateXlsxFileMeta({ fileName: "empty.xlsx", sizeBytes: 0 }).ok).toBe(false);
    expect(
      validateXlsxFileMeta({
        fileName: "huge.xlsx",
        sizeBytes: DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES + 1,
      }),
    ).toMatchObject({
      ok: false,
      code: "FILE_TOO_LARGE",
      messageKey: "validation.xlsxSizeLimit",
      messageParams: { maxMb: 10 },
    });
  });
});
