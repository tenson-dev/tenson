import {
  changePasswordSchema,
  createNewPasswordSchema,
  validationMessage,
} from "@workspace/shared";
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

export function createChangePasswordFormSchema(min: number) {
  return changePasswordSchema
    .safeExtend({
      newPassword: createNewPasswordSchema(min),
      confirmPassword: confirmationField,
      revokeOtherSessions: z.boolean(),
    })
    .refine(passwordsMatch, mismatch);
}

export function createResetPasswordFormSchema(min: number) {
  return z
    .object({ newPassword: createNewPasswordSchema(min), confirmPassword: confirmationField })
    .refine(passwordsMatch, mismatch);
}
