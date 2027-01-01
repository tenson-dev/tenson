import { z } from "zod";

import type { EntityTranslationLocale } from "../i18n";
import { type ValidationKey, validationMessage } from "../validation";

export const quietHoursTimeSchema = z.iso.time({
  precision: -1,
  error: validationMessage("validation.quietHoursTime"),
});

// 表单按输入原文计数，API 在去掉首尾空格后才校验长度。
const remarkLength = z.maxLength(500, validationMessage("validation.remarkMax"));
export const remarkFieldSchema = z.string().check(remarkLength);
export const optionalRemarkInputSchema = z.string().trim().check(remarkLength).nullish();

// 表单提示输入规则，API 报告格式错误。两端沿用各自的翻译键。
export function createDictCodeSchema(formatMessage: ValidationKey) {
  return z
    .string()
    .trim()
    .min(2, validationMessage("validation.dictionaryCodeRange"))
    .max(64, validationMessage("validation.dictionaryCodeRange"))
    .regex(/^[a-z][a-z0-9_]*$/, formatMessage);
}

export const dictNameFieldSchema = z
  .string()
  .trim()
  .min(1, validationMessage("validation.dictionaryNameRequired"))
  .max(100, validationMessage("validation.dictionaryNameMax"));

export const dictItemTextFields = {
  label: z
    .string()
    .trim()
    .min(1, validationMessage("validation.dictionaryLabelRequired"))
    .max(100, validationMessage("validation.dictionaryLabelMax")),
  value: z
    .string()
    .trim()
    .min(1, validationMessage("validation.dictionaryValueRequired"))
    .max(100, validationMessage("validation.dictionaryValueMax")),
};

const translation = z
  .string()
  .trim()
  .max(100, validationMessage("validation.dictionaryTranslationMax"));

export const dictTranslationFields = {
  "en-US": translation,
  "ja-JP": translation,
} satisfies Record<EntityTranslationLocale, typeof translation>;

export function createConfigKeySchema(formatMessage: ValidationKey) {
  return z
    .string()
    .trim()
    .min(2, validationMessage("validation.configKeyRange"))
    .max(100, validationMessage("validation.configKeyRange"))
    .regex(/^[a-zA-Z][a-zA-Z0-9._-]*$/, formatMessage);
}

export const configInputFields = {
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.configNameRequired"))
    .max(100, validationMessage("validation.configNameMax")),
  configValue: z.string().max(4000, validationMessage("validation.configValueMax")),
  isBuiltin: z.boolean(),
};
