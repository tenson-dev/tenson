"use client";

import { Calendar03Icon, Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  DatePicker as UiDatePicker,
  DatePickerClear as UiDatePickerClear,
  DatePickerContent as UiDatePickerContent,
  DatePickerHint as UiDatePickerHint,
  DatePickerInput as UiDatePickerInput,
  DatePickerPreset as UiDatePickerPreset,
  DatePickerTrigger as UiDatePickerTrigger,
  type DatePickerClearState,
  type DatePickerContentState,
  type DatePickerHintState,
  type DatePickerInputState,
  type DatePickerPresetState,
  type DatePickerState,
  type DatePickerTriggerState,
  type DatePickerValue,
} from "@ui-sdk/react/date-picker";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { useState, type ComponentProps, type ReactNode } from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";
import { CalendarMonths } from "./calendar";

const DEFAULT_TRIGGER_LABEL = "选择日期";
const DEFAULT_CLEAR_LABEL = "清除日期";

export const datePickerFieldVariants = cva(
  [
    "inline-flex max-w-full items-center overflow-hidden font-sans text-foreground",
    "transition-[color,background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none",
    "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
    "has-[[aria-invalid=true],[data-invalid]]:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:ring-destructive/20",
    "has-[data-disabled]:cursor-not-allowed has-[data-disabled]:opacity-50",
  ],
  {
    variants: {
      variant: {
        default: "border border-input bg-background shadow-xs",
        filled: "border border-transparent bg-input/50 focus-within:bg-background",
      },
      size: {
        sm: "h-8 rounded-md text-xs [&_[data-slot=date-picker-clear]]:size-6 [&_[data-slot=date-picker-input]]:px-2 [&_[data-slot=date-picker-input]]:text-xs [&_[data-slot=date-picker-trigger]]:size-6",
        md: "h-9 rounded-lg text-sm [&_[data-slot=date-picker-clear]]:size-7 [&_[data-slot=date-picker-input]]:px-2.5 [&_[data-slot=date-picker-input]]:text-sm [&_[data-slot=date-picker-trigger]]:size-7",
        lg: "h-10 rounded-lg text-sm [&_[data-slot=date-picker-clear]]:size-8 [&_[data-slot=date-picker-input]]:px-3 [&_[data-slot=date-picker-input]]:text-sm [&_[data-slot=date-picker-trigger]]:size-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

export interface DatePickerPresetOption {
  label: ReactNode;
  value: DatePickerValue;
}

type UiDatePickerProps = ComponentProps<typeof UiDatePicker>;
type UiDatePickerInputProps = ComponentProps<typeof UiDatePickerInput>;
type UiDatePickerTriggerProps = ComponentProps<typeof UiDatePickerTrigger>;
type UiDatePickerClearProps = ComponentProps<typeof UiDatePickerClear>;
type UiDatePickerContentProps = ComponentProps<typeof UiDatePickerContent>;
type UiDatePickerHintProps = ComponentProps<typeof UiDatePickerHint>;
type UiDatePickerPresetProps = ComponentProps<typeof UiDatePickerPreset>;
type DatePickerFieldVariantProps = VariantProps<typeof datePickerFieldVariants>;

export interface DatePickerOwnProps {
  variant?: DatePickerFieldVariantProps["variant"];
  size?: DatePickerFieldVariantProps["size"];
  clearable?: boolean;
  clearLabel?: string;
  triggerLabel?: string;
  placeholder?: string;
  endPlaceholder?: string;
  inputAriaLabel?: string;
  endInputAriaLabel?: string;
  rangeSeparator?: ReactNode;
  captionLayout?: "label" | "dropdown";
  presets?: readonly DatePickerPresetOption[];
  showHint?: boolean;
  align?: UiDatePickerContentProps["align"];
  side?: UiDatePickerContentProps["side"];
  sideOffset?: UiDatePickerContentProps["sideOffset"];
  fieldClassName?: string;
  contentClassName?: string;
}

export type DatePickerProps = Omit<UiDatePickerProps, keyof DatePickerOwnProps> &
  DatePickerOwnProps;

export const DatePicker = ({
  align = "start",
  captionLayout = "label",
  children,
  className,
  clearLabel = DEFAULT_CLEAR_LABEL,
  clearable = false,
  contentClassName,
  endInputAriaLabel = "结束日期",
  endPlaceholder = "结束日期",
  fieldClassName,
  inputAriaLabel,
  locale = "zh-CN",
  mode = "single",
  months,
  placeholder,
  presets,
  rangeSeparator = "–",
  showHint = false,
  side = "bottom",
  sideOffset = 6,
  size = "md",
  triggerLabel = DEFAULT_TRIGGER_LABEL,
  variant = "default",
  weekdayFormat,
  ...props
}: DatePickerProps) => {
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const resolvedMonths = months ?? (mode === "range" ? 2 : 1);
  const resolvedPlaceholder = placeholder ?? (mode === "range" ? "开始日期" : "选择日期");
  const resolvedInputAriaLabel = inputAriaLabel ?? (mode === "range" ? "开始日期" : "日期");

  return (
    <UiDatePicker
      className={mergePartClassName<DatePickerState>("inline-flex flex-col gap-1", className)}
      locale={locale}
      mode={mode}
      months={resolvedMonths}
      weekdayFormat={weekdayFormat}
      {...props}
    >
      {children ?? (
        <>
          <div
            className={cn(datePickerFieldVariants({ size, variant }), fieldClassName)}
            data-slot="date-picker-field"
            ref={setAnchorEl}
          >
            <DatePickerInput
              aria-label={resolvedInputAriaLabel}
              className={mode === "range" ? "w-27" : "w-34 flex-1"}
              placeholder={resolvedPlaceholder}
            />
            {mode === "range" ? (
              <>
                <span
                  aria-hidden="true"
                  className="shrink-0 text-muted-foreground select-none"
                  data-slot="date-picker-separator"
                >
                  {rangeSeparator}
                </span>
                <DatePickerInput
                  aria-label={endInputAriaLabel}
                  className="w-27"
                  end
                  placeholder={endPlaceholder}
                />
              </>
            ) : null}
            {clearable ? <DatePickerClear aria-label={clearLabel} /> : null}
            <DatePickerTrigger aria-label={triggerLabel} />
          </div>
          {showHint ? <DatePickerHint /> : null}
          <DatePickerContent
            align={align}
            anchor={anchorEl}
            className={contentClassName}
            side={side}
            sideOffset={sideOffset}
          >
            <CalendarMonths
              captionLayout={captionLayout}
              locale={locale}
              months={resolvedMonths}
              weekdayFormat={weekdayFormat}
            />
            {presets && presets.length > 0 ? (
              <div
                className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-3"
                data-slot="date-picker-presets"
              >
                {presets.map((preset) => (
                  <DatePickerPreset
                    key={
                      Array.isArray(preset.value)
                        ? `${preset.value[0]}..${preset.value[1]}`
                        : (preset.value ?? "empty")
                    }
                    value={preset.value}
                  >
                    {preset.label}
                  </DatePickerPreset>
                ))}
              </div>
            ) : null}
          </DatePickerContent>
        </>
      )}
    </UiDatePicker>
  );
};
DatePicker.displayName = "DatePicker";

export type DatePickerInputProps = UiDatePickerInputProps;

export const DatePickerInput = ({ className, ...props }: DatePickerInputProps) => (
  <UiDatePickerInput
    className={mergePartClassName<DatePickerInputState>(
      "h-full min-w-0 bg-transparent tabular-nums outline-none placeholder:text-muted-foreground data-disabled:cursor-not-allowed",
      className,
    )}
    {...props}
  />
);
DatePickerInput.displayName = "DatePickerInput";

export type DatePickerTriggerProps = UiDatePickerTriggerProps;

export const DatePickerTrigger = ({ children, className, ...props }: DatePickerTriggerProps) => (
  <UiDatePickerTrigger
    className={mergePartClassName<DatePickerTriggerState>(
      [
        "me-1 inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground",
        "transition-colors duration-150 ease-out motion-reduce:transition-none",
        "hover:bg-muted hover:text-foreground",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        "data-open:bg-muted data-open:text-foreground",
        "data-disabled:pointer-events-none data-disabled:opacity-50",
      ].join(" "),
      className,
    )}
    {...props}
  >
    {children ?? (
      <HugeiconsIcon
        aria-hidden="true"
        className="size-3.5"
        icon={Calendar03Icon}
        strokeWidth={2}
      />
    )}
  </UiDatePickerTrigger>
);
DatePickerTrigger.displayName = "DatePickerTrigger";

export type DatePickerClearProps = UiDatePickerClearProps;

export const DatePickerClear = ({ children, className, ...props }: DatePickerClearProps) => (
  <UiDatePickerClear
    className={mergePartClassName<DatePickerClearState>(
      [
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground",
        "transition-colors duration-150 ease-out motion-reduce:transition-none",
        "hover:bg-muted hover:text-foreground",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        "data-empty:hidden",
        "data-disabled:pointer-events-none data-disabled:opacity-50",
      ].join(" "),
      className,
    )}
    {...props}
  >
    {children ?? (
      <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Cancel01Icon} strokeWidth={2} />
    )}
  </UiDatePickerClear>
);
DatePickerClear.displayName = "DatePickerClear";

export type DatePickerContentProps = UiDatePickerContentProps;

export const DatePickerContent = ({
  align = "start",
  className,
  side = "bottom",
  sideOffset = 6,
  ...props
}: DatePickerContentProps) => (
  <UiDatePickerContent
    align={align}
    className={mergePartClassName<DatePickerContentState>(
      [
        "z-50 w-fit origin-(--transform-origin) rounded-xl bg-popover p-3 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/5 outline-hidden duration-100 dark:ring-foreground/10",
        "data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2",
        "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        "data-[presentation=sheet]:w-full data-[presentation=sheet]:rounded-t-xl data-[presentation=sheet]:rounded-b-none",
      ].join(" "),
      className,
    )}
    side={side}
    sideOffset={sideOffset}
    {...props}
  />
);
DatePickerContent.displayName = "DatePickerContent";

export type DatePickerHintProps = UiDatePickerHintProps;

export const DatePickerHint = ({ className, ...props }: DatePickerHintProps) => (
  <UiDatePickerHint
    className={mergePartClassName<DatePickerHintState>("text-xs text-muted-foreground", className)}
    {...props}
  />
);
DatePickerHint.displayName = "DatePickerHint";

export type DatePickerPresetProps = UiDatePickerPresetProps;

export const DatePickerPreset = ({ className, ...props }: DatePickerPresetProps) => (
  <UiDatePickerPreset
    className={mergePartClassName<DatePickerPresetState>(
      [
        "inline-flex h-7 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground",
        "transition-colors duration-150 motion-reduce:transition-none",
        "hover:bg-muted",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        "data-selected:border-primary data-selected:bg-primary data-selected:text-primary-foreground",
        "data-disabled:pointer-events-none data-disabled:opacity-50",
      ].join(" "),
      className,
    )}
    {...props}
  />
);
DatePickerPreset.displayName = "DatePickerPreset";

export {
  addDays,
  addMonths,
  addYears,
  endOfMonth,
  endOfWeek,
  formatDate,
  formatDateRange,
  isISODate,
  parseDate,
  startOfMonth,
  startOfWeek,
  todayDate,
  toISODate,
} from "@ui-sdk/react/date";
export type { DateField, DateParts, DatePattern, ISODate } from "@ui-sdk/react/date";
export {
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarMonthSelect,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
  CalendarYearSelect,
  createDatePickerController,
} from "@ui-sdk/react/date-picker";
export type {
  DateMatcher,
  DateMatchers,
  DatePickerApi,
  DatePickerChangeOptions,
  DatePickerClearState,
  DatePickerContentState,
  DatePickerController,
  DatePickerDismissReason,
  DatePickerHintState,
  DatePickerInputState,
  DatePickerMode,
  DatePickerMonthChangeReason,
  DatePickerOpenChangeReason,
  DatePickerOptions,
  DatePickerPresetState,
  DatePickerPrimitive,
  DatePickerState,
  DatePickerTriggerState,
  DatePickerValue,
  DatePickerValueChangeReason,
  ISOMonth,
} from "@ui-sdk/react/date-picker";
