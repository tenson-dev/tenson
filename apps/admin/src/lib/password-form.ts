import { changePasswordSchema, newPasswordSchema } from "@workspace/shared";
import { z } from "zod";

const confirmationField = z.string().min(1, "请再次输入新密码");
const passwordsMatch = ({
  newPassword,
  confirmPassword,
}: {
  newPassword: string;
  confirmPassword: string;
}) => newPassword === confirmPassword;
const mismatch = { path: ["confirmPassword"], message: "两次输入的新密码不一致" };

export const changePasswordFormSchema = changePasswordSchema
  .safeExtend({ confirmPassword: confirmationField, revokeOtherSessions: z.boolean() })
  .refine(passwordsMatch, mismatch);

export const resetPasswordFormSchema = z
  .object({ newPassword: newPasswordSchema, confirmPassword: confirmationField })
  .refine(passwordsMatch, mismatch);
