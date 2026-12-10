import { z } from "zod";

import { validationMessage } from "../validation";

export const newPasswordSchema = z
  .string()
  .min(8, validationMessage("validation.passwordMin"))
  .max(128, validationMessage("validation.passwordMax"))
  .regex(/\p{L}/u, validationMessage("validation.passwordLetter"))
  .regex(/\p{Nd}/u, validationMessage("validation.passwordNumber"));

export const changePasswordSchema = z
  .strictObject({
    currentPassword: z
      .string()
      .min(1, validationMessage("validation.passwordCurrentRequired"))
      .max(128, validationMessage("validation.passwordCurrentMax")),
    newPassword: newPasswordSchema,
    revokeOtherSessions: z.boolean().default(true),
  })
  .refine(({ currentPassword, newPassword }) => currentPassword !== newPassword, {
    path: ["newPassword"],
    message: validationMessage("validation.passwordDifferent"),
  });
