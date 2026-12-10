import { validationMessage } from "@workspace/shared";
import { changePasswordSchema, newPasswordSchema } from "@workspace/shared";
import { z } from "zod";

const confirmationField = z.string().min(1, validationMessage("validation.passwordRepeat"));
const passwordsMatch = ({
  newPassword,
  confirmPassword,
}: {
  newPassword: string;
  confirmPassword: string;
}) => newPassword === confirmPassword;
const mismatch = {
  path: ["confirmPassword"],
  message: validationMessage("validation.passwordMismatch"),
};

export const changePasswordFormSchema = changePasswordSchema
  .safeExtend({ confirmPassword: confirmationField, revokeOtherSessions: z.boolean() })
  .refine(passwordsMatch, mismatch);

export const resetPasswordFormSchema = z
  .object({ newPassword: newPasswordSchema, confirmPassword: confirmationField })
  .refine(passwordsMatch, mismatch);
