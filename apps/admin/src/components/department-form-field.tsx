import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { Field, FieldTitle } from "@workspace/ui/components/field";

import { type FieldErrorMeta, isFieldInvalid } from "../lib/form";
import { FormFieldError } from "./form-field-error";

interface DepartmentFormFieldProps {
  field: {
    state: { value: number | null; meta: FieldErrorMeta };
    handleChange: (value: number | null) => void;
  };
  label: string;
  nodes: readonly DeptTreeNode[];
}

export function DepartmentFormField({ field, label, nodes }: DepartmentFormFieldProps) {
  const { meta, value } = field.state;
  const invalid = isFieldInvalid(meta);

  return (
    <Field className="gap-1.5" data-invalid={invalid || undefined}>
      <FieldTitle required>{label}</FieldTitle>
      <DeptTreeSelect mode="single" nodes={nodes} onChange={field.handleChange} value={value} />
      {invalid ? <FormFieldError className="text-xs" errors={meta.errors} value={value} /> : null}
    </Field>
  );
}
