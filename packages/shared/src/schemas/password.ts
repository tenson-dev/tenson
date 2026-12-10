import { z } from "zod";

export const newPasswordSchema = z
  .string()
  .min(8, "新密码至少需要 8 个字符")
  .max(128, "新密码最多 128 个字符")
  .regex(/\p{L}/u, "新密码至少需要一个字母")
  .regex(/\p{Nd}/u, "新密码至少需要一个数字");

export const changePasswordSchema = z
  .strictObject({
    currentPassword: z.string().min(1, "请输入当前密码").max(128, "当前密码最多 128 个字符"),
    newPassword: newPasswordSchema,
    revokeOtherSessions: z.boolean().default(true),
  })
  .refine(({ currentPassword, newPassword }) => currentPassword !== newPassword, {
    path: ["newPassword"],
    message: "新密码不能与当前密码相同",
  });
