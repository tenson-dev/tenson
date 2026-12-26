import { z } from "zod";

import { isSensitiveKey } from "../redaction";
import { validationMessage } from "../validation";

const HEADER_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
export const mcpHeaderName = z
  .string()
  .trim()
  .min(1, validationMessage("validation.mcpAuthHeaderNameRequired"))
  .max(128, validationMessage("validation.mcpAuthHeaderNameMax"))
  .regex(HEADER_NAME_REGEX, validationMessage("validation.mcpAuthHeaderNameFormat"))
  .refine(
    (name) =>
      !["host", "content-length", "transfer-encoding", "connection", "__proto__"].includes(
        name.toLowerCase(),
      ),
    validationMessage("validation.mcpAuthHeaderNameFormat"),
  );
export const mcpHeaderValue = z
  .string()
  .trim()
  .min(1, validationMessage("validation.mcpAuthHeaderValueRequired"))
  .max(4096, validationMessage("validation.mcpAuthHeaderValueMax"))
  .regex(/^[\t\x20-\x7E\x80-\xFF]+$/, validationMessage("validation.mcpHeaderValueInvalid"));

export const mcpCustomHeaderName = mcpHeaderName.refine(
  (name) => !isSensitiveKey(name),
  validationMessage("validation.mcpHeaderSensitive"),
);

export function hasDuplicateMcpHeaders(names: string[]) {
  return new Set(names.map((name) => name.trim().toLowerCase())).size !== names.length;
}
