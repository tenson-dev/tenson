import {
  createFormHook,
  createFormHookContexts,
  revalidateLogic,
  useSelector,
  type ValidationLogicFn,
} from "@tanstack/react-form";
import { lazyRouteComponent } from "@tanstack/react-router";
import { formatFieldValidation } from "@workspace/shared";
import { DeptTreeSelect, type DeptTreeSelectProps } from "@workspace/ui/blocks/dept-tree-select";
import type { PhoneInputProps } from "@workspace/ui/blocks/phone-input";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { NumberInput, type NumberInputProps } from "@workspace/ui/components/number-input";
import {
  PasswordInput,
  PasswordInputControl,
  type PasswordInputProps,
  PasswordInputToggle,
} from "@workspace/ui/components/password-input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { cn } from "@workspace/ui/lib/utils";
import diff from "microdiff";
import { type ComponentProps, type ReactNode, Suspense, useEffect, useId, useRef } from "react";
import { useLocale, useTranslations } from "use-intl";

import {
  type ApiActionOptions,
  type ApiFetchClient,
  type ApiFetchResult,
  useApiAction,
} from "../lib/api-action";
import { FormDialog, type FormDialogProps } from "./form-dialog";
import { useUnsavedChanges } from "./unsaved-changes";

const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts();

interface FieldPresentation {
  id?: string;
  label?: ReactNode;
  labelAction?: ReactNode;
  description?: ReactNode;
  descriptionClassName?: string;
  required?: boolean;
  fieldClassName?: string;
  labelClassName?: string;
}

interface ControlAttributes {
  id: string;
  "aria-invalid"?: true;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

interface ControlProps extends FieldPresentation {
  group?: boolean;
  horizontal?: boolean;
  children: (attrs: ControlAttributes) => ReactNode;
}

function Control({
  id,
  label,
  labelAction,
  description,
  descriptionClassName,
  required,
  fieldClassName,
  labelClassName,
  group,
  horizontal,
  children,
}: ControlProps) {
  const field = useFieldContext<unknown>();
  const locale = useLocale();
  const translate = useTranslations();
  const generatedId = useId();
  const pendingBlur = useRef<AbortController>(null);
  useEffect(() => () => pendingBlur.current?.abort(), []);
  const controlId = id ?? generatedId;
  const labelId = label == null ? undefined : `${controlId}-label`;
  const descriptionId = description == null ? undefined : `${controlId}-description`;
  const { meta, value } = field.state;
  const attempted = useSelector(field.form.store, (state) => state.submissionAttempts > 0);
  const invalid = (meta.isBlurred || attempted) && !meta.isValid;
  const errors = invalid
    ? meta.errors.flatMap((error) => {
        const message = formatFieldValidation(error, locale, translate, value);
        return message ? [{ message }] : [];
      })
    : [];
  const errorId = errors.length ? `${controlId}-error` : undefined;
  const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined;
  const attributes = {
    id: controlId,
    "aria-invalid": invalid || undefined,
    "aria-labelledby": labelId,
    "aria-describedby": describedBy,
  } as const;

  const caption =
    label == null ? null : group ? (
      <FieldTitle className={labelClassName} id={labelId} required={required}>
        {label}
      </FieldTitle>
    ) : (
      <FieldLabel className={labelClassName} htmlFor={controlId} id={labelId} required={required}>
        {label}
      </FieldLabel>
    );

  const descriptionNode = descriptionId ? (
    <FieldDescription id={descriptionId} className={descriptionClassName}>
      {description}
    </FieldDescription>
  ) : null;

  return (
    <Field
      orientation={horizontal ? "horizontal" : undefined}
      aria-describedby={group ? describedBy : undefined}
      aria-invalid={group ? attributes["aria-invalid"] : undefined}
      aria-labelledby={group ? labelId : undefined}
      className={cn("gap-1.5", fieldClassName)}
      data-invalid={attributes["aria-invalid"]}
      onBlur={(event) => {
        // Tabbing between a composite control's buttons does not leave the field.
        const source = event.currentTarget;
        const destination = event.relatedTarget;
        if (source.contains(destination)) return;
        if (!destination?.matches(":active")) {
          field.handleBlur();
          return;
        }

        // Updating errors during a press can move the next control before the browser clicks it.
        pendingBlur.current?.abort();
        const release = new AbortController();
        pendingBlur.current = release;
        const finishBlur = () => {
          release.abort();
          pendingBlur.current = null;
          requestAnimationFrame(() => {
            if (source.isConnected) field.handleBlur();
          });
        };
        const options = { capture: true, once: true, signal: release.signal };
        source.ownerDocument.addEventListener("pointerup", finishBlur, options);
        source.ownerDocument.addEventListener("pointercancel", finishBlur, options);
      }}
    >
      {horizontal ? (
        <div className="flex-1 space-y-1">
          {caption}
          {descriptionNode}
        </div>
      ) : labelAction ? (
        <div className="flex items-center justify-between gap-2">
          {caption}
          {labelAction}
        </div>
      ) : (
        caption
      )}
      {children(attributes)}
      {!horizontal && descriptionNode}
      {errorId ? <FieldError className="text-xs" id={errorId} errors={errors} /> : null}
    </Field>
  );
}

function Text({
  className,
  autoComplete,
  disabled,
  maxLength,
  placeholder,
  type,
  children,
  ...presentation
}: FieldPresentation &
  Pick<
    ComponentProps<typeof Input>,
    "autoComplete" | "className" | "disabled" | "maxLength" | "placeholder" | "type"
  > & { children?: ReactNode }) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <>
          <Input
            {...attrs}
            autoComplete={autoComplete}
            className={className}
            disabled={disabled}
            maxLength={maxLength}
            name={field.name}
            onChange={(event) => field.handleChange(event.target.value)}
            placeholder={placeholder}
            required={presentation.required}
            type={type}
            value={field.state.value}
          />
          {children}
        </>
      )}
    </Control>
  );
}

function TextArea({
  className,
  disabled,
  maxLength,
  placeholder,
  rows,
  ...presentation
}: FieldPresentation &
  Pick<
    ComponentProps<typeof Textarea>,
    "className" | "disabled" | "maxLength" | "placeholder" | "rows"
  >) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <Textarea
          {...attrs}
          className={className}
          disabled={disabled}
          maxLength={maxLength}
          name={field.name}
          onChange={(event) => field.handleChange(event.target.value)}
          placeholder={placeholder}
          required={presentation.required}
          rows={rows}
          value={field.state.value}
        />
      )}
    </Control>
  );
}

function Password({
  autoComplete = "new-password",
  disabled,
  maxLength,
  placeholder,
  size,
  ...presentation
}: FieldPresentation &
  Pick<PasswordInputProps, "autoComplete" | "disabled" | "maxLength" | "placeholder" | "size">) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <PasswordInput
          aria-invalid={attrs["aria-invalid"]}
          autoComplete={autoComplete}
          disabled={disabled}
          name={field.name}
          onValueChange={field.handleChange}
          required={presentation.required}
          size={size}
          value={field.state.value}
        >
          <PasswordInputControl {...attrs} maxLength={maxLength} placeholder={placeholder} />
          <PasswordInputToggle render={(props) => <button {...props} aria-controls={attrs.id} />} />
        </PasswordInput>
      )}
    </Control>
  );
}

// 登录表单也会注册 Phone，区号和号码规则延迟到用户准备填写手机号时加载。
const PhoneInput = lazyRouteComponent(
  () => import("@workspace/ui/blocks/phone-input"),
  "PhoneInput",
);

export function preloadPhoneInput() {
  void PhoneInput.preload?.();
}

function Phone({
  defaultCountry = "CN",
  disabled,
  placeholder,
  showFlags,
  ...presentation
}: FieldPresentation &
  Partial<Pick<PhoneInputProps, "defaultCountry" | "disabled" | "placeholder" | "showFlags">>) {
  const field = useFieldContext<string>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <Suspense fallback={<Skeleton className="h-9 w-full" />}>
          <PhoneInput
            {...attrs}
            autoComplete="tel"
            defaultCountry={defaultCountry}
            disabled={disabled}
            name={field.name}
            onValueChange={(next) => field.handleChange(next ?? "")}
            placeholder={placeholder}
            required={presentation.required}
            showFlags={showFlags}
            value={field.state.value || null}
          />
        </Suspense>
      )}
    </Control>
  );
}

function Department({
  nodes,
  disabledIds,
  allowClear,
  searchable,
  className,
  ...presentation
}: FieldPresentation &
  Pick<DeptTreeSelectProps, "nodes" | "disabledIds" | "searchable" | "className"> & {
    allowClear?: boolean;
  }) {
  const field = useFieldContext<number | null>();
  return (
    <Control {...presentation} group>
      {() => (
        <DeptTreeSelect
          allowClear={allowClear}
          className={className}
          disabledIds={disabledIds}
          mode="single"
          nodes={nodes}
          onChange={field.handleChange}
          searchable={searchable}
          value={field.state.value}
        />
      )}
    </Control>
  );
}

function SelectField<T extends string>({
  items,
  disabled,
  placeholder,
  size,
  className,
  value,
  onValueChange,
  ...presentation
}: FieldPresentation & {
  items: { value: T; label: string }[];
  disabled?: boolean;
  placeholder?: string;
  size?: ComponentProps<typeof SelectTrigger>["size"];
  className?: string;
  value?: T | null;
  onValueChange?: (next: T) => void;
}) {
  const field = useFieldContext<T | null | undefined>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <Select<T>
          disabled={disabled}
          items={items}
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) => {
            if (next === null) return;
            if (onValueChange) onValueChange(next);
            else field.handleChange(next);
          }}
          value={value === undefined ? (field.state.value ?? null) : value}
        >
          <SelectTrigger
            {...attrs}
            aria-required={presentation.required}
            className={cn("w-full", className)}
            size={size}
          >
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Control>
  );
}

function Segmented<T extends string>({
  items,
  size,
  fullWidth,
  ...presentation
}: FieldPresentation & {
  items: readonly { value: T; label: string }[];
  size?: "sm" | "default";
  fullWidth?: boolean;
}) {
  const field = useFieldContext<T>();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <SegmentedControl<T>
          {...attrs}
          fullWidth={fullWidth}
          onValueChange={(next) => {
            if (next) field.handleChange(next);
          }}
          size={size}
          value={field.state.value}
        >
          <SegmentedControlIndicator />
          {items.map((item) => (
            <SegmentedControlItem key={item.value} value={item.value}>
              {item.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      )}
    </Control>
  );
}

function Numeric({
  controls,
  format,
  max,
  min,
  size,
  smallStep,
  step,
  placeholder,
  ...presentation
}: FieldPresentation &
  Pick<
    NumberInputProps,
    "controls" | "format" | "max" | "min" | "size" | "smallStep" | "step" | "placeholder"
  >) {
  const field = useFieldContext<number | null>();
  return (
    <Control {...presentation}>
      {({ id, ...attrs }) => (
        <NumberInput
          {...attrs}
          controls={controls}
          format={format}
          inputId={id}
          max={max}
          min={min}
          name={field.name}
          onValueChange={field.handleChange}
          placeholder={placeholder}
          size={size}
          smallStep={smallStep}
          step={step}
          value={field.state.value}
        />
      )}
    </Control>
  );
}

function SwitchField({ disabled, ...presentation }: FieldPresentation & { disabled?: boolean }) {
  const field = useFieldContext<boolean>();
  return (
    <Control {...presentation} horizontal>
      {(attrs) => (
        <Switch
          {...attrs}
          checked={field.state.value}
          disabled={disabled}
          onCheckedChange={field.handleChange}
        />
      )}
    </Control>
  );
}

function CheckboxGroup<T extends string | number>({
  items,
  ...presentation
}: FieldPresentation & { items: readonly { value: T; label: string }[] }) {
  const field = useFieldContext<T[]>();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <div className="flex flex-wrap gap-2 rounded-lg border p-3">
          {items.map(({ value, label }) => {
            const checkboxId = `${attrs.id}-${value}`;
            return (
              <label
                className="flex cursor-pointer items-center gap-1.5 text-xs"
                htmlFor={checkboxId}
                key={value}
              >
                <Checkbox
                  checked={field.state.value.includes(value)}
                  id={checkboxId}
                  onCheckedChange={(checked) =>
                    field.handleChange((values) =>
                      checked === true
                        ? [...values, value]
                        : values.filter((item) => item !== value),
                    )
                  }
                />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      )}
    </Control>
  );
}

function BoundForm({
  blocked,
  protectUnsaved = false,
  ...props
}: Omit<ComponentProps<"form">, "onSubmit" | "noValidate"> & {
  blocked?: boolean;
  protectUnsaved?: boolean;
}) {
  const form = useFormContext();
  const dirty = useSelector(form.store, (state) => protectUnsaved && !state.isDefaultValue);
  useUnsavedChanges(dirty);
  return (
    <form
      {...props}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked && !form.state.isSubmitting) void form.handleSubmit();
      }}
    />
  );
}

function BoundDialog(props: Omit<FormDialogProps, "onSubmit" | "pending" | "dirty">) {
  const form = useFormContext();
  const pending = useSelector(form.store, (state) => state.isSubmitting);
  const dirty = useSelector(form.store, (state) => !state.isDefaultValue);
  return (
    <FormDialog
      {...props}
      dirty={dirty}
      onSubmit={() => {
        if (!form.state.isSubmitting) return form.handleSubmit();
      }}
      pending={pending}
    />
  );
}

export const { useAppForm: useAdminForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: {
    Control,
    CheckboxGroup,
    Text,
    Textarea: TextArea,
    Password,
    Phone,
    Department,
    Select: SelectField,
    Segmented,
    Number: Numeric,
    Switch: SwitchField,
  },
  formComponents: { Dialog: BoundDialog, Form: BoundForm },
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
