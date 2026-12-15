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
import { useId, useState, type ComponentProps, type ReactNode } from "react";

import { useUiLabels, type UiLabelProps } from "../lib/labels";
import { UiLocaleProvider, useUiLocale } from "../lib/locale";
import { mergePartClassName } from "../lib/merge-part-class-name";
import { CalendarMonths } from "./calendar";

export const datePickerFieldVariants = cva(
  [
    "inline-flex max-w-full items-center overflow-hidden font-sans text-foreground",
    "transition-[color,background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none",
    "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
    "in-data-open:border-ring in-data-open:ring-2 in-data-open:ring-ring/30",
    "has-[[aria-invalid=true],[data-invalid]]:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:ring-destructive/20",
    "has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50",
  ],
  {
    variants: {
      variant: {
        default:
          "border border-input bg-background shadow-xs not-has-data-disabled:hover:border-ring/70",
        filled:
          "border border-transparent bg-input/50 focus-within:bg-background in-data-open:bg-background",
      },
      size: {
        sm: "h-8 rounded-lg text-sm [&_[data-slot=date-picker-clear]]:size-6 [&_[data-slot=date-picker-input]]:px-2 [&_[data-slot=date-picker-input]]:text-sm [&_[data-slot=date-picker-trigger]]:size-6",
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

export interface DatePickerOwnProps extends UiLabelProps<"datePicker"> {
  calendarLabels?: UiLabelProps<"calendar">["labels"];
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
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  captionLayout = "label",
  calendarLabels,
  children,
  className,
  clearLabel,
  clearable = false,
  contentClassName,
  endInputAriaLabel,
  endPlaceholder,
  fieldClassName,
  id,
  inputAriaLabel,
  labels,
  locale,
  mode = "single",
  months,
  placeholder,
  presets,
  rangeSeparator = "–",
  showHint = false,
  side = "bottom",
  sideOffset = 6,
  size = "md",
  triggerLabel,
  variant = "default",
  weekdayFormat,
  ...props
}: DatePickerProps) => {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("datePicker", { locale: currentLocale, labels });
  const generatedId = useId();
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const resolvedMonths = months ?? (mode === "range" ? 2 : 1);
  const resolvedPlaceholder = placeholder ?? (mode === "range" ? text.start : text.choose);
  const resolvedStartLabel = inputAriaLabel ?? text.start;
  const resolvedEndLabel = endInputAriaLabel ?? text.end;
  const isRange = mode === "range";
  const startLabelId = `${id ?? generatedId}-start-label`;
  const endLabelId = `${id ?? generatedId}-end-label`;
  // Keep range inputs compact for 10-char dates while still expanding when stretched by fieldClassName.
  const inputClassName = isRange ? "w-[6.25em] flex-auto text-center" : "w-34 flex-1";
  const singleInputAriaLabel =
    inputAriaLabel ?? ariaLabel ?? (ariaLabelledBy ? undefined : text.date);
  const rangeStartAriaLabel = ariaLabelledBy
    ? undefined
    : (inputAriaLabel ?? (ariaLabel ? `${ariaLabel} ${text.start}` : text.start));
  const rangeEndAriaLabel = ariaLabelledBy
    ? undefined
    : (endInputAriaLabel ?? (ariaLabel ? `${ariaLabel} ${text.end}` : text.end));

  return (
    <UiLocaleProvider locale={currentLocale}>
      <UiDatePicker
        className={mergePartClassName<DatePickerState>(
          "inline-flex flex-col gap-1 data-[mode=range]:max-w-full",
          className,
        )}
        locale={currentLocale}
        mode={mode}
        months={resolvedMonths}
        weekdayFormat={weekdayFormat}
        {...(children
          ? {
              "aria-describedby": ariaDescribedBy,
              "aria-invalid": ariaInvalid,
              "aria-label": ariaLabel,
              "aria-labelledby": ariaLabelledBy,
              id,
            }
          : undefined)}
        {...props}
      >
        {children ?? (
          <>
            {isRange && ariaLabelledBy ? (
              <>
                <span className="sr-only" id={startLabelId}>
                  {resolvedStartLabel}
                </span>
                <span className="sr-only" id={endLabelId}>
                  {resolvedEndLabel}
                </span>
              </>
            ) : null}
            <div
              className={cn(
                datePickerFieldVariants({ size, variant }),
                isRange ? "w-fit px-1 [&_[data-slot=date-picker-input]]:px-0.5" : "pe-1",
                fieldClassName,
              )}
              data-slot="date-picker-field"
              ref={setAnchorEl}
            >
              {isRange ? <DatePickerTrigger aria-label={triggerLabel ?? text.choose} /> : null}
              <DatePickerInput
                aria-describedby={ariaDescribedBy}
                aria-invalid={ariaInvalid}
                aria-label={isRange ? rangeStartAriaLabel : singleInputAriaLabel}
                aria-labelledby={
                  isRange
                    ? ariaLabelledBy
                      ? `${ariaLabelledBy} ${startLabelId}`
                      : undefined
                    : ariaLabelledBy
                }
                className={inputClassName}
                id={id}
                placeholder={resolvedPlaceholder}
              />
              {isRange ? (
                <>
                  <span
                    aria-hidden="true"
                    className="shrink-0 px-0.5 leading-none text-muted-foreground/60 select-none"
                    data-slot="date-picker-separator"
                  >
                    {rangeSeparator}
                  </span>
                  <DatePickerInput
                    aria-describedby={ariaDescribedBy}
                    aria-invalid={ariaInvalid}
                    aria-label={rangeEndAriaLabel}
                    aria-labelledby={ariaLabelledBy ? `${ariaLabelledBy} ${endLabelId}` : undefined}
                    className={inputClassName}
                    end
                    id={id ? `${id}-end` : undefined}
                    placeholder={endPlaceholder ?? text.end}
                  />
                </>
              ) : null}
              {clearable ? <DatePickerClear aria-label={clearLabel ?? text.clear} /> : null}
              {isRange ? null : <DatePickerTrigger aria-label={triggerLabel ?? text.choose} />}
            </div>
            {showHint ? (
              <DatePickerHint>{({ example }) => text.hint(example)}</DatePickerHint>
            ) : null}
            <DatePickerContent
              aria-label={text.choose}
              align={align}
              anchor={anchorEl}
              className={cn("flex flex-col", contentClassName)}
              side={side}
              sideOffset={sideOffset}
            >
              <CalendarMonths
                captionLayout={captionLayout}
                className="overflow-y-auto overscroll-contain"
                labels={calendarLabels}
                locale={currentLocale}
                months={resolvedMonths}
                weekdayFormat={weekdayFormat}
              />
              {presets && presets.length > 0 ? (
                <div
                  className="mt-3 flex shrink-0 flex-wrap items-center gap-1.5 border-t border-border/70 pt-3"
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
    </UiLocaleProvider>
  );
};
DatePicker.displayName = "DatePicker";

export type DatePickerInputProps = UiDatePickerInputProps & UiLabelProps<"datePicker">;

export const DatePickerInput = ({
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  className,
  end,
  locale,
  labels,
  ...props
}: DatePickerInputProps) => {
  const text = useUiLabels("datePicker", { locale, labels });
  return (
    <UiDatePickerInput
      end={end}
      aria-label={ariaLabel ?? (ariaLabelledBy ? undefined : end ? text.end : text.date)}
      aria-labelledby={ariaLabelledBy}
      className={mergePartClassName<DatePickerInputState>(
        "h-full min-w-0 bg-transparent tabular-nums outline-none placeholder:text-muted-foreground data-disabled:cursor-not-allowed",
        className,
      )}
      {...props}
    />
  );
};
DatePickerInput.displayName = "DatePickerInput";

export type DatePickerTriggerProps = UiDatePickerTriggerProps & UiLabelProps<"datePicker">;

export const DatePickerTrigger = ({
  children,
  className,
  locale,
  labels,
  ...props
}: DatePickerTriggerProps) => {
  const text = useUiLabels("datePicker", { locale, labels });
  return (
    <UiDatePickerTrigger
      aria-label={text.choose}
      className={mergePartClassName<DatePickerTriggerState>(
        [
          "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground",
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
};
DatePickerTrigger.displayName = "DatePickerTrigger";

export type DatePickerClearProps = UiDatePickerClearProps & UiLabelProps<"datePicker">;

export const DatePickerClear = ({
  children,
  className,
  locale,
  labels,
  ...props
}: DatePickerClearProps) => {
  const text = useUiLabels("datePicker", { locale, labels });
  return (
    <UiDatePickerClear
      aria-label={text.clear}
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
        <HugeiconsIcon
          aria-hidden="true"
          className="size-3.5"
          icon={Cancel01Icon}
          strokeWidth={2}
        />
      )}
    </UiDatePickerClear>
  );
};
DatePickerClear.displayName = "DatePickerClear";

export type DatePickerContentProps = UiDatePickerContentProps & UiLabelProps<"datePicker">;

export const DatePickerContent = ({
  align = "start",
  className,
  locale,
  labels,
  side = "bottom",
  sideOffset = 6,
  ...props
}: DatePickerContentProps) => {
  const text = useUiLabels("datePicker", { locale, labels });
  return (
    <UiDatePickerContent
      aria-label={text.choose}
      align={align}
      className={mergePartClassName<DatePickerContentState>(
        [
          "z-50 max-h-(--available-height) w-fit origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-xl bg-popover p-3 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/5 outline-hidden transition-[opacity,scale,translate] duration-100 motion-reduce:transition-none dark:ring-foreground/10",
          "data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0",
          "data-[side=bottom]:data-starting-style:-translate-y-2 data-[side=left]:data-starting-style:translate-x-2 data-[side=right]:data-starting-style:-translate-x-2 data-[side=top]:data-starting-style:translate-y-2",
          "data-[presentation=sheet]:w-full data-[presentation=sheet]:rounded-t-xl data-[presentation=sheet]:rounded-b-none",
        ].join(" "),
        className,
      )}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  );
};
DatePickerContent.displayName = "DatePickerContent";

export type DatePickerHintProps = UiDatePickerHintProps & UiLabelProps<"datePicker">;

export const DatePickerHint = ({
  children,
  className,
  locale,
  labels,
  ...props
}: DatePickerHintProps) => {
  const text = useUiLabels("datePicker", { locale, labels });
  return (
    <UiDatePickerHint
      className={mergePartClassName<DatePickerHintState>(
        "text-xs text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children ?? (({ example }) => text.hint(example))}
    </UiDatePickerHint>
  );
};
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
