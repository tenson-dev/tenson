import { z } from "zod";

import type { AttachmentFieldRule } from "../files";
import { validationMessage } from "../validation";

export const attachmentExampleRecordNoSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, validationMessage("validation.attachmentExampleRecordNo"));

export const ATTACHMENT_EXAMPLE_FIELDS = {
  body: {
    allowFileSelection: true,
    maxFiles: 1,
    maxSizeBytes: 5 * 1024 * 1024,
    allowedExtensions: [".pdf", ".docx", ".txt"],
  },
  supplements: {
    allowFileSelection: false,
    maxFiles: 5,
    maxSizeBytes: 10 * 1024 * 1024,
    allowedExtensions: [
      ".pdf",
      ".docx",
      ".xlsx",
      ".xls",
      ".png",
      ".jpg",
      ".jpeg",
      ".webp",
      ".gif",
      ".txt",
      ".csv",
    ],
  },
} as const satisfies Record<string, AttachmentFieldRule>;
