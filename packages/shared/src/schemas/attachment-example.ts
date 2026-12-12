import { z } from "zod";

import { validationMessage } from "../validation";

export const attachmentExampleRecordNoSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, validationMessage("validation.attachmentExampleRecordNo"));

export const ATTACHMENT_EXAMPLE_FIELDS = {
  body: {
    maxFiles: 1,
    maxSizeBytes: 5 * 1024 * 1024,
    allowedExtensions: [".pdf", ".docx", ".txt"],
  },
  supplements: {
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
} as const;
