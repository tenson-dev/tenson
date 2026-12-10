"use client";

import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import * as CalendarPrimitive from "@ui-sdk/react/calendar";
import { buttonVariants, type Button } from "@workspace/ui/components/button";
import { cn } from "cn";
import * as React from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { UiLocaleProvider, uiLanguage, useUiLocale } from "../lib/locale";

export interface CalendarMonthsProps extends UiLabelProps<"calendar"> {
  months?: number;
  captionLayout?: "label" | "dropdown";
  buttonVariant?: React.ComponentProps<typeof Button>["variant"];
  weekdayFormat?: React.ComponentProps<typeof CalendarPrimitive.Calendar>["weekdayFormat"];
  previousLabel?: string;
  nextLabel?: string;
  monthLabel?: string;
  yearLabel?: string;
  className?: string;
}

function CalendarMonths({
  months = 1,
  locale,
  captionLayout = "label",
  buttonVariant = "ghost",
  weekdayFormat,
  labels,
  previousLabel,
  nextLabel,
  monthLabel,
  yearLabel,
  className,
}: CalendarMonthsProps) {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("calendar", { locale: currentLocale, labels });
  const renderDayLabel =
    uiLanguage(currentLocale) === "zh"
      ? ({ label }: CalendarPrimitive.CalendarDayState) => label.replace(/日$/u, "")
      : undefined;

  return (
    <div
      className={cn(
        "relative flex flex-col gap-4 [--cell-radius:var(--radius-4xl)] [--cell-size:--spacing(8)] md:flex-row",
        className,
      )}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1">
        <CalendarPrimitive.CalendarPrevious
          aria-label={previousLabel ?? text.previous}
          className={cn(
            buttonVariants({ variant: buttonVariant }),
            "pointer-events-auto z-10 size-(--cell-size) p-0 select-none data-disabled:opacity-50",
          )}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4"
            icon={ArrowLeftIcon}
            strokeWidth={2}
          />
        </CalendarPrimitive.CalendarPrevious>
        <CalendarPrimitive.CalendarNext
          aria-label={nextLabel ?? text.next}
          className={cn(
            buttonVariants({ variant: buttonVariant }),
            "pointer-events-auto z-10 size-(--cell-size) p-0 select-none data-disabled:opacity-50",
          )}
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4"
            icon={ArrowRightIcon}
            strokeWidth={2}
          />
        </CalendarPrimitive.CalendarNext>
      </div>
      {Array.from({ length: months }, (_, offset) => (
        <CalendarMonth
          captionLayout={captionLayout}
          key={offset}
          monthLabel={monthLabel ?? text.month}
          months={months}
          offset={offset}
          renderDayLabel={renderDayLabel}
          shortWeekdays={weekdayFormat === undefined}
          yearLabel={yearLabel ?? text.year}
        />
      ))}
    </div>
  );
}

function Calendar({
  className,
  locale,
  labels,
  months = 1,
  showOutsideDays = true,
  captionLayout = "label",
  buttonVariant = "ghost",
  weekdayFormat,
  previousLabel,
  nextLabel,
  monthLabel,
  yearLabel,
  children,
  ...props
}: React.ComponentProps<typeof CalendarPrimitive.Calendar> &
  UiLabelProps<"calendar"> & {
    captionLayout?: "label" | "dropdown";
    buttonVariant?: React.ComponentProps<typeof Button>["variant"];
    previousLabel?: string;
    nextLabel?: string;
    monthLabel?: string;
    yearLabel?: string;
  }) {
  const currentLocale = useUiLocale(locale);
  return (
    <UiLocaleProvider locale={currentLocale}>
      <CalendarPrimitive.Calendar
        className={cn(
          "group/calendar w-fit bg-background p-3 [--cell-radius:var(--radius-4xl)] [--cell-size:--spacing(8)] in-data-[slot=card-content]:bg-transparent in-data-[slot=popover-content]:bg-transparent",
          className,
        )}
        locale={currentLocale}
        months={months}
        showOutsideDays={showOutsideDays}
        weekdayFormat={weekdayFormat}
        {...props}
      >
        {children ?? (
          <CalendarMonths
            buttonVariant={buttonVariant}
            captionLayout={captionLayout}
            locale={currentLocale}
            labels={labels}
            monthLabel={monthLabel}
            months={months}
            nextLabel={nextLabel}
            previousLabel={previousLabel}
            weekdayFormat={weekdayFormat}
            yearLabel={yearLabel}
          />
        )}
      </CalendarPrimitive.Calendar>
    </UiLocaleProvider>
  );
}

function CalendarMonth({
  offset,
  months,
  captionLayout,
  shortWeekdays,
  monthLabel,
  yearLabel,
  renderDayLabel,
}: {
  offset: number;
  months: number;
  captionLayout: "label" | "dropdown";
  shortWeekdays: boolean;
  monthLabel: string;
  yearLabel: string;
  renderDayLabel?: (state: CalendarPrimitive.CalendarDayState) => string;
}) {
  return (
    <CalendarPrimitive.CalendarGrid offset={offset} className="w-full border-collapse">
      {(grid) => (
        <>
          <caption className="mb-4">
            <div className="flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)">
              {captionLayout === "dropdown" && offset === 0 ? (
                <span className="flex h-(--cell-size) w-full items-center justify-center gap-1.5 text-sm font-medium">
                  <CalendarDropdown kind="month" label={monthLabel} />
                  <CalendarDropdown kind="year" label={yearLabel} />
                </span>
              ) : offset === 0 ? (
                <CalendarPrimitive.CalendarHeading
                  className={cn("text-sm font-medium select-none", months > 1 && "sr-only")}
                />
              ) : null}
              {months > 1 && captionLayout === "label" && (
                <span aria-hidden="true" className="text-sm font-medium select-none">
                  {grid.label}
                </span>
              )}
            </div>
          </caption>
          <CalendarPrimitive.CalendarWeekdays className="[&>tr]:flex">
            {(index) => (
              <CalendarPrimitive.CalendarWeekday
                index={index}
                className="flex-1 rounded-(--cell-radius) text-[0.8rem] font-normal text-muted-foreground select-none"
              >
                {shortWeekdays ? (state) => state.label.slice(0, 2) : undefined}
              </CalendarPrimitive.CalendarWeekday>
            )}
          </CalendarPrimitive.CalendarWeekdays>
          <CalendarPrimitive.CalendarWeeks className="[&>tr]:mt-2 [&>tr]:flex [&>tr]:w-full [&>tr>td]:flex-1">
            {(cell) => <CalendarDay value={cell.date}>{renderDayLabel}</CalendarDay>}
          </CalendarPrimitive.CalendarWeeks>
        </>
      )}
    </CalendarPrimitive.CalendarGrid>
  );
}

function CalendarDropdown({ kind, label }: { kind: "month" | "year"; label: string }) {
  const Select =
    kind === "month" ? CalendarPrimitive.CalendarMonthSelect : CalendarPrimitive.CalendarYearSelect;

  return (
    <Select
      aria-label={label}
      className="absolute inset-0 bg-popover opacity-0"
      render={(props, state) => (
        <span className="relative rounded-(--cell-radius) border border-input has-focus:border-ring has-focus:ring-3 has-focus:ring-ring/30">
          <select {...props} />
          <span
            aria-hidden="true"
            className="flex h-8 items-center gap-1 rounded-(--cell-radius) pr-2 pl-3 text-sm font-medium select-none [&>svg]:size-3.5 [&>svg]:text-muted-foreground"
          >
            {state.options.find((option) => option.value === state.value)?.label ?? state.value}
            <HugeiconsIcon
              aria-hidden="true"
              className="size-4"
              icon={ArrowDownIcon}
              strokeWidth={2}
            />
          </span>
        </span>
      )}
    />
  );
}

function CalendarDay({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CalendarPrimitive.CalendarDay>) {
  return (
    <CalendarPrimitive.CalendarDay
      className={cn(
        "group/day relative aspect-square h-full w-full rounded-(--cell-radius) p-0 text-center outline-none select-none",
        "[&:first-child[data-selected]>span]:rounded-l-(--cell-radius) [&:last-child[data-selected]>span]:rounded-r-(--cell-radius)",
        "data-today:rounded-(--cell-radius) data-today:bg-muted data-today:text-foreground data-today:data-selected:rounded-none",
        "data-range-start:isolate data-range-start:z-0 data-range-start:rounded-l-(--cell-radius) data-range-start:bg-muted data-range-start:after:absolute data-range-start:after:inset-y-0 data-range-start:after:right-0 data-range-start:after:w-4 data-range-start:after:bg-muted",
        "data-range-middle:rounded-none",
        "data-range-end:isolate data-range-end:z-0 data-range-end:rounded-r-(--cell-radius) data-range-end:bg-muted data-range-end:after:absolute data-range-end:after:inset-y-0 data-range-end:after:left-0 data-range-end:after:w-4 data-range-end:after:bg-muted",
        "data-outside:text-muted-foreground",
        "data-unavailable:line-through data-disabled:text-muted-foreground data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {(state) => {
        const isRange = state.rangeStart || state.rangeEnd || state.inRange;
        const isMiddle = state.inRange && !state.rangeStart && !state.rangeEnd;

        return (
          <span
            data-selected-single={state.selected && !isRange}
            data-range-start={state.rangeStart}
            data-range-end={state.rangeEnd}
            data-range-middle={isMiddle}
            className={cn(
              buttonVariants({ variant: "ghost", size: "icon" }),
              "relative isolate z-10 flex aspect-square size-auto w-full min-w-(--cell-size) flex-col gap-1 border-0 leading-none font-normal group-focus-visible/day:relative group-focus-visible/day:z-10 group-focus-visible/day:border-ring group-focus-visible/day:ring-[3px] group-focus-visible/day:ring-ring/50 data-[range-end=true]:rounded-(--cell-radius) data-[range-end=true]:rounded-r-(--cell-radius) data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-muted data-[range-middle=true]:text-foreground data-[range-start=true]:rounded-(--cell-radius) data-[range-start=true]:rounded-l-(--cell-radius) data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground dark:hover:text-foreground [&>span]:text-xs [&>span]:opacity-70",
            )}
          >
            {typeof children === "function" ? children(state) : (children ?? state.label)}
          </span>
        );
      }}
    </CalendarPrimitive.CalendarDay>
  );
}

export { Calendar, CalendarDay, CalendarMonths };
