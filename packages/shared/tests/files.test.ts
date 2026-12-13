import {
  ATTACHMENT_EXAMPLE_FIELDS,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  extractFileExtension,
  FILE_BIZ_TYPES,
  fileUploadAcceptAttribute,
  filePreviewKind,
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
  it.each([
    [".doc", "application/msword", true],
    [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", true],
    [".xls", "application/vnd.ms-excel", false],
    [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", false],
    [".ppt", "application/vnd.ms-powerpoint", false],
    [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", false],
  ] as const)(
    "accepts %s only with its Office MIME type and in eligible fields",
    (extension, mimeType, body) => {
      const fileName = "季度报表" + extension.toUpperCase();
      const meta = { fileName, mimeType, sizeBytes: 4096 };
      expect(validateUploadFileMeta(meta)).toEqual({
        ok: true,
        normalizedFileName: fileName,
        normalizedMimeType: mimeType,
        extension,
      });
      expect(fileUploadAcceptAttribute(FILE_BIZ_TYPES.GENERAL_ATTACHMENT).split(",")).toEqual(
        expect.arrayContaining([extension, mimeType]),
      );
      expect(ATTACHMENT_EXAMPLE_FIELDS.supplements.allowedExtensions).toContain(extension);
      expect(
        ATTACHMENT_EXAMPLE_FIELDS.body.allowedExtensions.some((ext) => ext === extension),
      ).toBe(body);
      expect(filePreviewKind(mimeType)).toBeUndefined();
      const wrongExtension = extension.endsWith("x") ? extension.slice(0, -1) : extension + "x";
      expect(
        validateUploadFileMeta({ ...meta, fileName: "report" + wrongExtension }),
      ).toMatchObject({
        ok: false,
        messageKey: "validation.uploadExtensionMismatch",
      });
      expect(validateUploadFileMeta({ ...meta, mimeType: "application/octet-stream" }).ok).toBe(
        false,
      );
    },
  );

  it("keeps the final extension and whole Unicode characters when shortening an upload name", () => {
    const stem = "a".repeat(250);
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
    expect(extractFileExtension("a".repeat(255) + ".xlsx")).toBe(".xlsx");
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
