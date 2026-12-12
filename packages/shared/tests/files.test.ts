import {
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  extractFileExtension,
  PERMISSION_CATALOG,
  PERMISSIONS,
  sanitizeFileName,
  validateUploadFileMeta,
} from "@workspace/shared";
import { describe, expect, it } from "vitest";

it("keeps deletion outside the file list subtree when granting file management access", () => {
  const remove = PERMISSION_CATALOG.find((item) => item.code === "system:file:delete");
  expect(remove?.parentCode).toBe(PERMISSIONS.SYSTEM);
});

describe("shared file upload validation and filename sanitization", () => {
  it("accepts allowlisted MIME types with matching extensions", () => {
    const res = validateUploadFileMeta({
      fileName: "季度报表.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: 4096,
    });

    expect(res).toEqual({
      ok: true,
      normalizedFileName: "季度报表.xlsx",
      normalizedMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      extension: ".xlsx",
    });
  });

  it("keeps the final extension and whole Unicode characters when shortening an upload name", () => {
    const stem = "a".repeat(195);
    const result = validateUploadFileMeta({
      fileName: stem + "📄.draft.PDF",
      mimeType: "application/pdf",
      sizeBytes: 4096,
    });
    expect(result).toEqual({
      ok: true,
      normalizedFileName: stem + ".PDF",
      normalizedMimeType: "application/pdf",
      extension: ".pdf",
    });
    expect(extractFileExtension("a".repeat(200) + ".xlsx")).toBe(".xlsx");
  });

  it("rejects disallowed MIME types, mismatched extensions, and oversized files", () => {
    expect(
      validateUploadFileMeta({
        fileName: "shell.sh",
        mimeType: "application/x-sh",
        sizeBytes: 128,
      }).ok,
    ).toBe(false);

    expect(
      validateUploadFileMeta({
        fileName: "payload.exe",
        mimeType: "image/png",
        sizeBytes: 128,
      }),
    ).toEqual({
      ok: false,
      messageKey: "validation.uploadExtensionMismatch",
      messageParams: { extension: ".exe", mime: "image/png" },
    });

    expect(
      validateUploadFileMeta({
        fileName: "huge.pdf",
        mimeType: "application/pdf",
        sizeBytes: DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES + 1,
      }),
    ).toMatchObject({
      ok: false,
      messageKey: "validation.uploadSizeLimit",
    });

    expect(
      validateUploadFileMeta({
        fileName: "empty.txt",
        mimeType: "text/plain",
        sizeBytes: 0,
      }).ok,
    ).toBe(false);
  });

  it("strips path traversal segments and control characters from file names", () => {
    expect(sanitizeFileName("../../etc/passwd.txt")).toBe("passwd.txt");
    expect(sanitizeFileName('report\r\n"bad".pdf')).toBe("report_bad_.pdf");
    expect(extractFileExtension("avatar.JPG")).toBe(".jpg");
    expect(extractFileExtension("no-extension")).toBeNull();
  });
});
