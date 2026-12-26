import {
  DateTimePicker as UiDateTimePicker,
  type DateTimePickerProps,
} from "@tenson/ui/blocks/datetime-picker";
import {
  DatePicker as UiDatePicker,
  type DatePickerProps,
} from "@tenson/ui/components/date-picker";
import { cn } from "@tenson/ui/lib/utils";
import { useLocale, useTimeZone } from "use-intl";

import { useFieldContext } from "./context";
import { type FieldPresentation, Control } from "./control";

export function DatePickerField({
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

export function DateRangePickerField({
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

export function DateTimePickerField({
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
