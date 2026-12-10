export interface FieldErrorMeta {
  readonly isTouched: boolean;
  readonly isValid: boolean;
  readonly errors: readonly unknown[];
}

export function isFieldInvalid(meta: Pick<FieldErrorMeta, "isTouched" | "isValid">): boolean {
  return meta.isTouched && !meta.isValid;
}

export function toFieldErrors(
  errors: readonly unknown[],
  locale: Locale,
  translate: TranslateValidation,
  fieldValue?: unknown,
): Array<{ message: string }> {
  return errors.flatMap((error) => {
    const message = formatFieldValidation(error, locale, translate, fieldValue);
    return message ? [{ message }] : [];
  });
}
import { formatFieldValidation, type TranslateValidation } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
