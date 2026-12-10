import { z } from "zod";

import { isValidPhoneNumber } from "../redaction";
import { validationMessage } from "../validation";

export const nameFieldSchema = z
  .string()
  .trim()
  .min(1, validationMessage("validation.nameRequired"))
  .max(100, validationMessage("validation.nameMax"));

export const optionalPhoneInputSchema = z
  .string()
  .trim()
  .refine((value) => value === "" || isValidPhoneNumber(value), {
    message: validationMessage("validation.phoneFormat"),
  });
