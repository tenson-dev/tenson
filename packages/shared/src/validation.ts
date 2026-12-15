import { en, ja, zhCN } from "zod/locales";
import type { $ZodIssue, $ZodRawIssue } from "zod/v4/core";

import type { Locale } from "./i18n";
import type validation from "./i18n/messages/validation/zh-CN";

export type MessageParams = Readonly<Record<string, string | number>>;

export interface MessageReference<Key extends string> {
  readonly messageKey: Key;
  readonly messageParams?: MessageParams;
}

export type ValidationKey = `validation.${keyof typeof validation}`;

export type TranslateValidation = (key: ValidationKey, params?: MessageParams) => string;

const zodErrorMap = {
  "zh-CN": zhCN().localeError,
  "en-US": en().localeError,
  "ja-JP": ja().localeError,
};

export function validationMessage(key: ValidationKey): ValidationKey {
  return key;
}

export function isValidationKey(key: string): key is ValidationKey {
  return key.startsWith("validation.");
}

export function getValidationIssueParams(issue: $ZodIssue): MessageParams | undefined {
  if (issue.code === "custom") return issue.params;
  // Zod reports .min() and .max() limits on the issue instead of in custom params.
  if (issue.code === "too_small" && typeof issue.minimum === "number") {
    return { min: issue.minimum };
  }
  if (issue.code === "too_big" && typeof issue.maximum === "number") {
    return { max: issue.maximum };
  }
  return undefined;
}

export function formatValidationIssue(
  issue: $ZodIssue,
  locale: Locale,
  translate: TranslateValidation,
  input?: unknown,
): string {
  if (isValidationKey(issue.message)) {
    return translate(issue.message, getValidationIssueParams(issue));
  }
  // Zod's structural messages use the input type, which finalized issues omit by default.
  const result = zodErrorMap[locale]({ ...issue, input } as $ZodRawIssue);
  return typeof result === "string" ? result : (result?.message ?? issue.message);
}

export function formatFieldValidation(
  error: unknown,
  locale: Locale,
  translate: TranslateValidation,
  fieldValue?: unknown,
): string | undefined {
  if (typeof error === "string") {
    return isValidationKey(error) ? translate(error) : error;
  }
  if (!error || typeof error !== "object" || !("message" in error)) return undefined;
  if (typeof error.message !== "string") return undefined;
  if ("code" in error)
    return formatValidationIssue(error as $ZodIssue, locale, translate, fieldValue);
  return isValidationKey(error.message) ? translate(error.message) : error.message;
}
