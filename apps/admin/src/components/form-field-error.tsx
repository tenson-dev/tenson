import { FieldError } from "@workspace/ui/components/field";
import type { ComponentProps } from "react";
import { useLocale, useTranslations } from "use-intl";

import { toFieldErrors } from "../lib/form";

interface FormFieldErrorProps extends Omit<ComponentProps<typeof FieldError>, "errors"> {
  readonly errors: readonly unknown[];
  readonly value?: unknown;
}

export function FormFieldError({ errors, value, ...props }: FormFieldErrorProps) {
  const locale = useLocale();
  const translate = useTranslations();
  return <FieldError {...props} errors={toFieldErrors(errors, locale, translate, value)} />;
}
