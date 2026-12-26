import { createFormHook, revalidateLogic, type ValidationLogicFn } from "@tanstack/react-form";
import diff from "microdiff";

import {
  type ApiActionOptions,
  type ApiFetchClient,
  type ApiFetchResult,
  useApiAction,
} from "../../../lib/api/api-action";
import { AttachmentsField } from "./attachments";
import {
  CheckboxGroup,
  RadioGroupField,
  Segmented,
  SelectField,
  SwitchField,
} from "./choice-fields";
import {
  AsyncComboboxField,
  CascadeSelectField,
  ComboboxField,
  Department,
} from "./combobox-fields";
import { fieldContext, formContext } from "./context";
import { Control } from "./control";
import { DatePickerField, DateRangePickerField, DateTimePickerField } from "./date-fields";
import { JsonEditorField, RichTextEditorField } from "./editor-fields";
import { BoundDialog, BoundForm, BoundSheet } from "./form-containers";
import { Numeric, Password, Phone, Text, TextArea } from "./input-fields";

export const { useAppForm: useAdminForm, withFieldGroup: withAdminFieldGroup } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: {
    Attachments: AttachmentsField,
    AsyncCombobox: AsyncComboboxField,
    CascadeSelect: CascadeSelectField,
    CheckboxGroup,
    Combobox: ComboboxField,
    Control,
    DatePicker: DatePickerField,
    DateRangePicker: DateRangePickerField,
    DateTimePicker: DateTimePickerField,
    Department,
    JsonEditor: JsonEditorField,
    Number: Numeric,
    Password,
    Phone,
    RadioGroup: RadioGroupField,
    RichTextEditor: RichTextEditorField,
    Segmented,
    Select: SelectField,
    Switch: SwitchField,
    Text,
    Textarea: TextArea,
  },
  formComponents: { Dialog: BoundDialog, Form: BoundForm, Sheet: BoundSheet },
});

const validateOnBlur = revalidateLogic({ mode: "blur", modeAfterSubmission: "blur" });
const validateOnChange = revalidateLogic({ mode: "change" });
// TanStack Form checks existing field errors before its submit-time form validation.
const validationLogic: ValidationLogicFn = (context) =>
  (context.event.type === "blur" ? validateOnBlur : validateOnChange)(context);

export function formValidation<T>(schema: T) {
  return {
    canSubmitWhenInvalid: true,
    validationLogic,
    validators: { onDynamic: schema },
  };
}

// PATCH 按顶层字段替换。嵌套值即使只改了一项，也要提交该字段的完整新值。
export function changedFields<T extends object, U extends T>(initial: T, current: U): Partial<U> {
  const patch: Partial<U> = {};
  for (const { path } of diff(initial, current)) {
    const key = path[0] as keyof U;
    patch[key] = current[key];
  }
  return patch;
}

export function useDialogFormAction(onSaved: () => void) {
  const { pending, run } = useApiAction();
  return {
    pending,
    run: <TData,>(
      request: (api: ApiFetchClient) => Promise<ApiFetchResult<TData>>,
      options: Omit<ApiActionOptions<TData>, "onSuccess">,
    ) => run(request, { ...options, onSuccess: onSaved }),
  };
}

export { preloadPhoneInput } from "./input-fields";

export { preloadRichTextEditor } from "./editor-fields";
