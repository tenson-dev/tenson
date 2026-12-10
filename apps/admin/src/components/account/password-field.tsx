import { Field, FieldDescription, FieldLabel } from "@workspace/ui/components/field";
import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from "@workspace/ui/components/password-input";

import { type FieldErrorMeta, isFieldInvalid } from "../../lib/form";
import { FormFieldError } from "../form-field-error";

export function PasswordField({
  id,
  name,
  label,
  value,
  onValueChange,
  meta,
  disabled,
  current = false,
  description,
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  meta: FieldErrorMeta;
  disabled: boolean;
  current?: boolean;
  description?: string;
}) {
  const invalid = isFieldInvalid(meta);
  const errorId = `${id}-error`;
  const descriptionId = `${id}-description`;

  return (
    <Field data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id} required>
        {label}
      </FieldLabel>
      <PasswordInput
        aria-invalid={invalid || undefined}
        autoComplete={current ? "current-password" : "new-password"}
        disabled={disabled}
        name={name}
        onValueChange={onValueChange}
        required
        value={value}
      >
        <PasswordInputControl
          aria-describedby={
            [description ? descriptionId : "", invalid ? errorId : ""].filter(Boolean).join(" ") ||
            undefined
          }
          aria-invalid={invalid || undefined}
          id={id}
        />
        <PasswordInputToggle
          aria-label="显示或隐藏密码"
          render={(props) => <button {...props} aria-controls={id} />}
        />
      </PasswordInput>
      {description && <FieldDescription id={descriptionId}>{description}</FieldDescription>}
      {invalid && <FormFieldError errors={meta.errors} value={value} id={errorId} />}
    </Field>
  );
}
