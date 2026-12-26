import {
  createFormHook,
  createFormHookContexts,
  revalidateLogic,
  useSelector,
  type ValidationLogicFn,
} from "@tanstack/react-form";
import type { QueryKey } from "@tanstack/react-query";
import { lazyRouteComponent } from "@tanstack/react-router";
import { formatFieldValidation } from "@tenson/shared";
import {
  AsyncCombobox as UiAsyncCombobox,
  type AsyncComboboxOption,
  type AsyncComboboxProps,
} from "@tenson/ui/blocks/async-combobox";
import {
  CascadeSelect as UiCascadeSelect,
  CascadeSelectContent,
  CascadeSelectInput,
  CascadeSelectItems,
  CascadeSelectList,
  CascadeSelectNav,
  CascadeSelectTrigger,
  CascadeSelectValue,
  type CascadeSelectNode,
} from "@tenson/ui/blocks/cascade-select";
import {
  DateTimePicker as UiDateTimePicker,
  type DateTimePickerProps,
} from "@tenson/ui/blocks/datetime-picker";
import { DeptTreeSelect, type DeptTreeSelectProps } from "@tenson/ui/blocks/dept-tree-select";
import { JsonEditor as UiJsonEditor, type JsonEditorProps } from "@tenson/ui/blocks/json-editor";
import type { PhoneInputProps } from "@tenson/ui/blocks/phone-input";
import type { JSONContent, RichTextEditorProps } from "@tenson/ui/blocks/rich-text-editor";
import { Button } from "@tenson/ui/components/button";
import { Checkbox } from "@tenson/ui/components/checkbox";
import {
  Combobox as UiCombobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxSeparator,
} from "@tenson/ui/components/combobox";
import {
  DatePicker as UiDatePicker,
  type DatePickerProps,
} from "@tenson/ui/components/date-picker";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@tenson/ui/components/field";
import { Input } from "@tenson/ui/components/input";
import { NumberInput, type NumberInputProps } from "@tenson/ui/components/number-input";
import {
  PasswordInput,
  PasswordInputControl,
  type PasswordInputProps,
  PasswordInputToggle,
} from "@tenson/ui/components/password-input";
import { RadioGroup as UiRadioGroup, RadioGroupItem } from "@tenson/ui/components/radio-group";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Switch } from "@tenson/ui/components/switch";
import { Textarea } from "@tenson/ui/components/textarea";
import { useUiLabels } from "@tenson/ui/lib/labels";
import { cn } from "@tenson/ui/lib/utils";
import diff from "microdiff";
import { type ComponentProps, type ReactNode, Suspense, useEffect, useId, useRef } from "react";
import { useLocale, useTimeZone, useTranslations } from "use-intl";

import {
  type ApiActionOptions,
  type ApiFetchClient,
  type ApiFetchResult,
  useApiAction,
} from "../../lib/api/api-action";
import {
  AttachmentField,
  type AttachmentValue,
  type useAttachmentField,
} from "../attachments/attachment-field";
import type { FilePickerQuery } from "../attachments/file-picker";
import { FormDialog, type FormDialogProps } from "./form-dialog";
import { useDiscardConfirmDialog, useUnsavedChanges } from "./unsaved-changes";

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
  layout?: "stacked" | "split";
  meta?: ReactNode;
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
  layout = "stacked",
  meta: metaContent,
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

  const isSplit = layout === "split" && !horizontal;

  return (
    <Field
      orientation={horizontal ? "horizontal" : undefined}
      aria-describedby={group ? describedBy : undefined}
      aria-invalid={group ? attributes["aria-invalid"] : undefined}
      aria-labelledby={group ? labelId : undefined}
      className={cn(
        isSplit
          ? "grid gap-3 sm:grid-cols-[minmax(0,1fr)_17rem] sm:items-start sm:gap-x-8"
          : "gap-1.5",
        horizontal && (descriptionNode || metaContent) ? "items-start gap-4" : undefined,
        fieldClassName,
      )}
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
      {isSplit ? (
        <>
          <div className="min-w-0 space-y-1.5">
            {labelAction ? (
              <div className="flex flex-wrap items-center gap-2">
                {caption}
                {labelAction}
              </div>
            ) : (
              caption
            )}
            {descriptionNode}
            {metaContent}
          </div>
          <div className="min-w-0 space-y-1.5">
            {children(attributes)}
            {errorId ? <FieldError className="text-xs" id={errorId} errors={errors} /> : null}
          </div>
        </>
      ) : horizontal ? (
        <>
          <div className="min-w-0 flex-1 space-y-1">
            {labelAction ? (
              <div className="flex flex-wrap items-center gap-2">
                {caption}
                {labelAction}
              </div>
            ) : (
              caption
            )}
            {descriptionNode}
            {metaContent}
            {errorId ? <FieldError className="text-xs" id={errorId} errors={errors} /> : null}
          </div>
          <div className="shrink-0 pt-0.5">{children(attributes)}</div>
        </>
      ) : (
        <>
          {labelAction ? (
            <div className="flex items-center justify-between gap-2">
              {caption}
              {labelAction}
            </div>
          ) : (
            caption
          )}
          {children(attributes)}
          {descriptionNode}
          {metaContent}
          {errorId ? <FieldError className="text-xs" id={errorId} errors={errors} /> : null}
        </>
      )}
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
const PhoneInput = lazyRouteComponent(() => import("@tenson/ui/blocks/phone-input"), "PhoneInput");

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
  disabled,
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
    | "controls"
    | "disabled"
    | "format"
    | "max"
    | "min"
    | "size"
    | "smallStep"
    | "step"
    | "placeholder"
  >) {
  const field = useFieldContext<number | null>();
  return (
    <Control {...presentation}>
      {({ id, ...attrs }) => (
        <NumberInput
          {...attrs}
          controls={controls}
          disabled={disabled}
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
          value={field.state.value ?? null}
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

const LazyRichTextEditor = lazyRouteComponent(
  () => import("@tenson/ui/blocks/rich-text-editor"),
  "RichTextEditor",
);

export function preloadRichTextEditor() {
  void LazyRichTextEditor.preload?.();
}

function DatePickerField({
  clearable = true,
  disabled,
  max,
  min,
  placeholder,
  size,
  className,
  fieldClassName: dateFieldClassName,
  ...presentation
}: FieldPresentation &
  Pick<DatePickerProps, "clearable" | "disabled" | "max" | "min" | "placeholder" | "size"> & {
    className?: string;
    dateFieldClassName?: string;
  }) {
  const field = useFieldContext<string | null>();
  const locale = useLocale();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiDatePicker
          {...attrs}
          className={cn("w-full", className)}
          clearable={clearable}
          disabled={disabled}
          fieldClassName={cn("w-full", dateFieldClassName)}
          locale={locale}
          max={max}
          min={min}
          mode="single"
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) => {
            field.handleChange(typeof next === "string" ? next : null);
          }}
          placeholder={placeholder}
          required={presentation.required}
          size={size}
          value={field.state.value ?? null}
        />
      )}
    </Control>
  );
}

function DateRangePickerField({
  clearable = true,
  disabled,
  endPlaceholder,
  max,
  min,
  months = 2,
  placeholder,
  size,
  className,
  ...presentation
}: FieldPresentation &
  Pick<
    DatePickerProps,
    "clearable" | "disabled" | "endPlaceholder" | "max" | "min" | "months" | "placeholder" | "size"
  > & { className?: string }) {
  const field = useFieldContext<[string, string] | null>();
  const locale = useLocale();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <UiDatePicker
          {...attrs}
          className={cn("w-full", className)}
          clearable={clearable}
          disabled={disabled}
          endPlaceholder={endPlaceholder}
          locale={locale}
          max={max}
          min={min}
          mode="range"
          months={months}
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) => {
            field.handleChange(Array.isArray(next) ? (next as [string, string]) : null);
          }}
          placeholder={placeholder}
          required={presentation.required}
          size={size}
          value={field.state.value ?? null}
        />
      )}
    </Control>
  );
}

function DateTimePickerField({
  className,
  disabled,
  hourCycle,
  max,
  min,
  readOnly,
  showSeconds,
  timeZone,
  ...presentation
}: FieldPresentation &
  Pick<
    DateTimePickerProps,
    "className" | "disabled" | "hourCycle" | "max" | "min" | "readOnly" | "showSeconds" | "timeZone"
  >) {
  const field = useFieldContext<string>();
  const locale = useLocale();
  const activeTimeZone = useTimeZone();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiDateTimePicker
          {...attrs}
          className={cn("w-full", className)}
          disabled={disabled}
          hourCycle={hourCycle}
          locale={locale}
          max={max}
          min={min}
          name={field.name}
          onValueChange={field.handleChange}
          readOnly={readOnly}
          required={presentation.required}
          showSeconds={showSeconds}
          timeZone={timeZone ?? activeTimeZone}
          value={field.state.value}
        />
      )}
    </Control>
  );
}

function ComboboxField<T extends string>({
  items,
  disabled,
  placeholder,
  showClear = true,
  emptyMessage,
  className,
  contentClassName,
  ...presentation
}: FieldPresentation & {
  items: readonly {
    value: T;
    label: string;
    disabled?: boolean;
    group?: string;
    content?: ReactNode;
  }[];
  disabled?: boolean;
  placeholder?: string;
  showClear?: boolean;
  emptyMessage?: string;
  className?: string;
  contentClassName?: string;
}) {
  const field = useFieldContext<T | null>();
  const locale = useLocale();
  const contentByValue = new Map(items.map((item) => [item.value, item.content]));
  const hasGroups = items.some((item) => item.group !== undefined);
  type DataItem = { value: T; label: string; disabled?: boolean };
  type DataGroup = { type: "group"; label: string; items: DataItem[] };
  type DataEntry = DataItem | DataGroup;
  const comboboxItems: DataEntry[] = hasGroups
    ? Array.from(Map.groupBy(items, (item) => item.group ?? "")).flatMap<DataEntry>(
        ([group, groupItems]): DataEntry[] => {
          const mapped: DataItem[] = groupItems.map(({ value, label, disabled: itemDisabled }) => ({
            value,
            label,
            disabled: itemDisabled,
          }));
          return group ? [{ type: "group" as const, label: group, items: mapped }] : mapped;
        },
      )
    : items.map(({ value, label, disabled: itemDisabled }) => ({
        value,
        label,
        disabled: itemDisabled,
      }));
  const renderItem = (item: DataItem) => (
    <ComboboxItem disabled={item.disabled} key={item.value} label={item.label} value={item.value}>
      {contentByValue.get(item.value) ?? item.label}
    </ComboboxItem>
  );
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiCombobox<T, false>
          disabled={disabled}
          items={comboboxItems}
          locale={locale}
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) => field.handleChange((next ?? null) as T | null)}
          value={field.state.value ?? null}
        >
          <ComboboxInput
            {...attrs}
            className={cn("w-full", className)}
            disabled={disabled}
            locale={locale}
            placeholder={placeholder}
            required={presentation.required}
            showClear={showClear}
          />
          <ComboboxContent className={contentClassName}>
            <ComboboxList>
              {(entry: DataEntry, index: number) =>
                "type" in entry ? (
                  <ComboboxGroup key={entry.label}>
                    {index > 0 && <ComboboxSeparator />}
                    <ComboboxLabel className="py-1.5 font-medium">{entry.label}</ComboboxLabel>
                    {entry.items.map(renderItem)}
                  </ComboboxGroup>
                ) : (
                  renderItem(entry)
                )
              }
            </ComboboxList>
            <ComboboxEmpty>{emptyMessage}</ComboboxEmpty>
          </ComboboxContent>
        </UiCombobox>
      )}
    </Control>
  );
}

function AsyncComboboxField<T extends string>({
  loadOptions,
  initialOptions,
  debounceMs,
  minLength,
  immediate,
  placeholder,
  disabled,
  showClear = true,
  className,
  ...presentation
}: FieldPresentation & {
  loadOptions: AsyncComboboxProps<T>["loadOptions"];
  initialOptions?: readonly AsyncComboboxOption<T>[];
  debounceMs?: number;
  minLength?: number;
  immediate?: boolean;
  placeholder?: string;
  disabled?: boolean;
  showClear?: boolean;
  className?: string;
}) {
  const field = useFieldContext<T | null>();
  const locale = useLocale();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiAsyncCombobox<T>
          {...attrs}
          className={className}
          debounceMs={debounceMs}
          disabled={disabled}
          immediate={immediate}
          initialOptions={initialOptions}
          loadOptions={loadOptions}
          locale={locale}
          minLength={minLength}
          name={field.name}
          onBlur={field.handleBlur}
          onValueChange={(next) => field.handleChange(next)}
          placeholder={placeholder}
          required={presentation.required}
          showClear={showClear}
          value={field.state.value ?? null}
        />
      )}
    </Control>
  );
}

function CascadeSelectField({
  items,
  disabled,
  placeholder,
  searchable = true,
  selectable = "leaf",
  className,
  ...presentation
}: FieldPresentation & {
  items: CascadeSelectNode[];
  disabled?: boolean;
  placeholder?: string;
  searchable?: boolean;
  selectable?: "leaf" | "any";
  className?: string;
}) {
  const field = useFieldContext<string | null>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiCascadeSelect
          disabled={disabled}
          items={items}
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) =>
            field.handleChange(typeof next === "string" && next ? next : null)
          }
          selectable={selectable}
          value={field.state.value ?? ""}
        >
          <CascadeSelectTrigger
            {...attrs}
            aria-required={presentation.required}
            className={cn("w-full", className)}
          >
            <CascadeSelectValue placeholder={placeholder} />
          </CascadeSelectTrigger>
          <CascadeSelectContent>
            {searchable ? (
              <CascadeSelectNav>
                <CascadeSelectInput />
              </CascadeSelectNav>
            ) : null}
            <CascadeSelectList>
              <CascadeSelectItems />
            </CascadeSelectList>
          </CascadeSelectContent>
        </UiCascadeSelect>
      )}
    </Control>
  );
}

function RadioGroupField<T extends string>({
  items,
  disabled,
  orientation = "vertical",
  className,
  ...presentation
}: FieldPresentation & {
  items: readonly { value: T; label: string; description?: string; disabled?: boolean }[];
  disabled?: boolean;
  orientation?: "horizontal" | "vertical";
  className?: string;
}) {
  const field = useFieldContext<T>();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <UiRadioGroup
          aria-describedby={attrs["aria-describedby"]}
          aria-invalid={attrs["aria-invalid"]}
          aria-labelledby={attrs["aria-labelledby"]}
          className={cn(
            orientation === "horizontal" ? "flex flex-wrap items-center gap-4" : "grid gap-2",
            className,
          )}
          disabled={disabled}
          name={field.name}
          onValueChange={(next) => {
            if (typeof next === "string") field.handleChange(next as T);
          }}
          value={field.state.value}
        >
          {items.map((item) => {
            const radioId = `${attrs.id}-${item.value}`;
            const itemDisabled = disabled || item.disabled;
            return (
              <label
                className={cn(
                  "flex items-start gap-2 text-sm",
                  itemDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                )}
                htmlFor={radioId}
                key={item.value}
              >
                <RadioGroupItem
                  className="mt-0.5"
                  disabled={itemDisabled}
                  id={radioId}
                  value={item.value}
                />
                <span className="space-y-0.5 text-start">
                  <span className="block font-medium text-foreground">{item.label}</span>
                  {item.description ? (
                    <span className="block text-xs text-muted-foreground">{item.description}</span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </UiRadioGroup>
      )}
    </Control>
  );
}

function RichTextEditorField({
  className,
  disabled,
  image,
  placeholder,
  readOnly,
  video,
  ...presentation
}: FieldPresentation &
  Pick<
    RichTextEditorProps,
    "className" | "disabled" | "image" | "placeholder" | "readOnly" | "video"
  >) {
  const field = useFieldContext<JSONContent>();
  const locale = useLocale();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <Suspense fallback={<Skeleton className="h-44 w-full rounded-lg" />}>
          <LazyRichTextEditor
            aria-describedby={attrs["aria-describedby"]}
            aria-invalid={attrs["aria-invalid"]}
            aria-labelledby={attrs["aria-labelledby"]}
            className={className}
            disabled={disabled}
            image={image}
            locale={locale}
            onBlur={field.handleBlur}
            onChange={field.handleChange}
            placeholder={placeholder}
            readOnly={readOnly}
            value={field.state.value}
            video={video}
          />
        </Suspense>
      )}
    </Control>
  );
}

function JsonEditorField({
  allowEmpty,
  className,
  disabled,
  expectObject,
  placeholder,
  readOnly,
  rows,
  showToolbar,
  ...presentation
}: FieldPresentation &
  Pick<
    JsonEditorProps,
    | "allowEmpty"
    | "className"
    | "disabled"
    | "expectObject"
    | "placeholder"
    | "readOnly"
    | "rows"
    | "showToolbar"
  >) {
  const field = useFieldContext<string>();
  const locale = useLocale();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiJsonEditor
          {...attrs}
          allowEmpty={allowEmpty}
          className={className}
          disabled={disabled}
          expectObject={expectObject}
          locale={locale}
          name={field.name}
          onBlur={field.handleBlur}
          onValueChange={field.handleChange}
          placeholder={placeholder}
          readOnly={readOnly}
          required={presentation.required}
          rows={rows}
          showToolbar={showToolbar}
          value={field.state.value}
        />
      )}
    </Control>
  );
}

function attachmentValuesEqual(
  a: AttachmentValue | undefined,
  b: AttachmentValue | undefined,
): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((item, index) => item === b[index]);
}

function AttachmentsField<TKey extends QueryKey>({
  attachment,
  disabled,
  queryCandidates,
  ...presentation
}: FieldPresentation & {
  attachment: ReturnType<typeof useAttachmentField>;
  disabled?: boolean;
  queryCandidates?: FilePickerQuery<TKey>;
}) {
  const field = useFieldContext<AttachmentValue>();
  const lastAttachmentValueRef = useRef<AttachmentValue>(attachment.value);
  const { clear, initialValue, reset, subscribe } = attachment;

  useEffect(() => {
    return subscribe((next) => {
      lastAttachmentValueRef.current = next;
      if (!attachmentValuesEqual(field.state.value, next)) {
        field.handleChange(next);
      }
    });
  }, [field, subscribe]);

  useEffect(() => {
    if (attachmentValuesEqual(field.state.value, lastAttachmentValueRef.current)) return;
    if (attachmentValuesEqual(field.state.value, initialValue)) {
      lastAttachmentValueRef.current = initialValue;
      reset({ silent: true });
    } else if (Array.isArray(field.state.value) && field.state.value.length === 0) {
      lastAttachmentValueRef.current = [];
      clear({ silent: true });
    }
  }, [clear, field.state.value, initialValue, reset]);

  return (
    <Control {...presentation} group>
      {(attrs) => (
        <AttachmentField
          aria-describedby={attrs["aria-describedby"]}
          aria-invalid={attrs["aria-invalid"]}
          aria-labelledby={attrs["aria-labelledby"]}
          disabled={disabled}
          field={attachment}
          id={attrs.id}
          queryCandidates={queryCandidates}
        />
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
  // 提交成功后可能在 React 重新渲染前重置表单并跳转。
  useUnsavedChanges(() => protectUnsaved && !form.state.isDefaultValue);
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

function BoundDialog(props: Omit<FormDialogProps, "onSubmit" | "pending" | "isDirty">) {
  const form = useFormContext();
  const pending = useSelector(form.store, (state) => state.isSubmitting);
  return (
    <FormDialog
      {...props}
      isDirty={() => !form.state.isDefaultValue}
      onSubmit={() => {
        if (!form.state.isSubmitting) return form.handleSubmit();
      }}
      pending={pending}
    />
  );
}

function BoundSheet({
  contentClassName,
  title,
  onClose,
  submitLabel,
  submitPendingLabel,
  submitDisabled,
  footerAction,
  footerNote,
  children,
}: Pick<
  FormDialogProps,
  "title" | "submitLabel" | "submitPendingLabel" | "children" | "contentClassName"
> & {
  onClose: () => void;
  footerAction?: ReactNode;
  footerNote?: ReactNode;
  submitDisabled?: boolean;
}) {
  const form = useFormContext();
  const pending = useSelector(form.store, (state) => state.isSubmitting);
  const attempts = useSelector(form.store, (state) => state.submissionAttempts);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 密码框等复合控件的容器也带错误标记。聚焦实际控件，才能把视口外的错误带回侧栏。
    if (attempts && !pending) {
      body.current
        ?.querySelector<HTMLElement>(
          ':is(input, textarea, select, button, [tabindex])[aria-invalid="true"]:not(:disabled)',
        )
        ?.focus();
    }
  }, [attempts, pending]);
  const text = useUiLabels("form", {});
  const { confirmDiscard, dialog } = useDiscardConfirmDialog();
  async function requestClose() {
    if (form.state.isSubmitting) return;
    if (form.state.isDefaultValue || (await confirmDiscard())) onClose();
  }
  return (
    <>
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) void requestClose();
        }}
      >
        <SheetContent
          side="right"
          className={cn("data-[side=right]:w-full data-[side=right]:sm:max-w-xl", contentClassName)}
        >
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          <BoundForm
            blocked={submitDisabled}
            protectUnsaved
            className="flex min-h-0 flex-1 flex-col"
          >
            <SheetBody ref={body} className="space-y-5 px-4 sm:px-6">
              {children}
            </SheetBody>
            <SheetFooter className="px-4 sm:px-6">
              {footerNote}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {footerAction}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={requestClose}
                >
                  {text.cancel}
                </Button>
                <Button type="submit" size="sm" disabled={pending || submitDisabled}>
                  {pending ? (submitPendingLabel ?? text.saving) : submitLabel}
                </Button>
              </div>
            </SheetFooter>
          </BoundForm>
        </SheetContent>
      </Sheet>
      {dialog}
    </>
  );
}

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
