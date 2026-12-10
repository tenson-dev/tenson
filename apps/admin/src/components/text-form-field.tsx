import { Field, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import type { Textarea } from "@workspace/ui/components/textarea";
import type { ChangeEvent, ComponentProps, ReactNode } from "react";

import { type FieldErrorMeta, isFieldInvalid } from "../lib/form";
import { FormFieldError } from "./form-field-error";

interface TextFormFieldProps extends Pick<
  ComponentProps<"input">,
  "autoComplete" | "className" | "disabled" | "maxLength" | "placeholder" | "type"
> {
  field: {
    name: string;
    state: { value: string; meta: FieldErrorMeta };
    handleBlur: () => void;
    handleChange: (value: string) => void;
  };
  id: string;
  label: ReactNode;
  labelClassName?: string;
  required?: boolean;
  control?: typeof Input | typeof Textarea;
  children?: ReactNode;
}

export function TextFormField({
  field,
  id,
  label,
  labelClassName,
  required,
  control: Control = Input,
  children,
  ...props
}: TextFormFieldProps) {
  const { value, meta } = field.state;
  const invalid = isFieldInvalid(meta);

  return (
    <Field className="gap-1.5" data-invalid={invalid || undefined}>
      <FieldLabel className={labelClassName} htmlFor={id} required={required}>
        {label}
      </FieldLabel>
      <Control
        {...props}
        aria-invalid={invalid || undefined}
        id={id}
        name={field.name}
        onBlur={field.handleBlur}
        onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
          field.handleChange(event.target.value)
        }
        value={value}
      />
      {children}
      {invalid ? <FormFieldError className="text-xs" errors={meta.errors} value={value} /> : null}
    </Field>
  );
}
