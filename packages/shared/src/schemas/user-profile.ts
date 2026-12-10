import { z } from "zod";

import { isValidPhoneNumber } from "../redaction";

export const nameFieldSchema = z
  .string()
  .trim()
  .min(1, "姓名不能为空")
  .max(100, "姓名最多 100 个字符");

export const optionalPhoneInputSchema = z
  .string()
  .trim()
  .refine((value) => value === "" || isValidPhoneNumber(value), {
    message: "请输入合法的手机号（7-20 位数字，可选国际区号前缀 +）",
  });
