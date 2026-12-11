import { z } from "zod";

import { validationMessage } from "../validation";

export const USER_PASSWORD_MAX_LENGTH = 128;

// Static request contracts describe the fixed bounds. The minimum is applied at each write.
export const initialPasswordInputSchema = z
  .string()
  .max(USER_PASSWORD_MAX_LENGTH, validationMessage("validation.passwordInitialMax"));

export const newPasswordInputSchema = z
  .string()
  .max(USER_PASSWORD_MAX_LENGTH, validationMessage("validation.passwordMax"));

export function createInitialPasswordSchema(min: number) {
  return initialPasswordInputSchema.min(min, validationMessage("validation.passwordInitialMin"));
}

export function createAdminResetPasswordSchema(min: number) {
  return newPasswordInputSchema.min(min, validationMessage("validation.passwordNewMin"));
}

export function createNewPasswordSchema(min: number) {
  return newPasswordInputSchema
    .min(min, validationMessage("validation.passwordMin"))
    .regex(/\p{L}/u, validationMessage("validation.passwordLetter"))
    .regex(/\p{Nd}/u, validationMessage("validation.passwordNumber"));
}

export const changePasswordSchema = z
  .strictObject({
    currentPassword: z
      .string()
      .min(1, validationMessage("validation.passwordCurrentRequired"))
      .max(USER_PASSWORD_MAX_LENGTH, validationMessage("validation.passwordCurrentMax")),
    newPassword: newPasswordInputSchema,
    revokeOtherSessions: z.boolean().default(true),
  })
  .refine(({ currentPassword, newPassword }) => currentPassword !== newPassword, {
    path: ["newPassword"],
    message: validationMessage("validation.passwordDifferent"),
  });
