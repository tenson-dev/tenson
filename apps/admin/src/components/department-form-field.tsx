import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { Field, FieldError, FieldTitle } from "@workspace/ui/components/field";
import { useUiLocale } from "@workspace/ui/lib/locale";

import { type FieldErrorMeta, isFieldInvalid, toFieldErrors } from "../lib/form";

interface DepartmentFormFieldProps {
  field: {
    state: { value: number | null; meta: FieldErrorMeta };
    handleChange: (value: number | null) => void;
  };
  label: string;
  nodes: readonly DeptTreeNode[];
}

export function DepartmentFormField({ field, label, nodes }: DepartmentFormFieldProps) {
  const locale = useUiLocale();
  const { meta, value } = field.state;
  const invalid = isFieldInvalid(meta);

  return (
    <Field className="gap-1.5" data-invalid={invalid || undefined}>
      <FieldTitle required>{label}</FieldTitle>
      <DeptTreeSelect
        locale={locale}
        mode="single"
        nodes={nodes}
        onChange={field.handleChange}
        value={value}
      />
      {invalid ? <FieldError className="text-xs" errors={toFieldErrors(meta.errors)} /> : null}
    </Field>
  );
}
