"use client";

import {
  DateInput as UiDateInput,
  DateInputSegment as UiDateInputSegment,
  type DateInputSegmentState,
  type DateInputSegmentType,
  type DateInputState,
} from "@ui-sdk/react/date-input";
import { renderElement } from "@ui-sdk/react/primitive";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";

import { useUiLocale } from "../lib/locale";
import { mergePartClassName } from "../lib/merge-part-class-name";
import { getSegmentClassName } from "../lib/segmented-input-styles";

export const dateInputVariants = cva(
  [
    "inline-flex max-w-full items-center gap-0.5 font-sans text-foreground",
    "transition-[color,background-color,border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none",
    "focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30",
    "has-[[aria-invalid=true],[data-invalid]]:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:border-destructive has-[[aria-invalid=true],[data-invalid]]:focus-within:ring-destructive/20 data-invalid:border-destructive",
    "data-disabled:cursor-not-allowed data-disabled:opacity-50",
    "data-readonly:bg-muted",
  ],
  {
    variants: {
      variant: {
        default: "border border-input bg-background shadow-xs",
        filled: "border border-transparent bg-input/50 focus-within:bg-background",
      },
      size: {
        sm: "h-8 rounded-md px-2 text-xs",
        md: "h-9 rounded-lg px-2.5 text-sm",
        lg: "h-10 rounded-lg px-3 text-sm",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  },
);

type UiDateInputProps = ComponentProps<typeof UiDateInput>;
type UiDateInputSegmentProps = ComponentProps<typeof UiDateInputSegment>;
type DateInputVariantProps = VariantProps<typeof dateInputVariants>;

export type DateSegmentLabels = Partial<Record<Exclude<DateInputSegmentType, "literal">, string>>;

export interface DateInputOwnProps {
  labels?: DateSegmentLabels;
  variant?: DateInputVariantProps["variant"];
  size?: DateInputVariantProps["size"];
  prefix?: ReactNode;
}

export type DateInputProps = Omit<UiDateInputProps, keyof DateInputOwnProps> & DateInputOwnProps;

export const DateInput = ({
  children,
  className,
  labels,
  locale,
  prefix,
  size,
  variant,
  ...props
}: DateInputProps) => {
  const currentLocale = useUiLocale(locale);
  const prefixNode =
    prefix !== undefined && prefix !== null ? (
      <span
        className="me-1 inline-flex shrink-0 items-center text-muted-foreground select-none [&_svg]:size-3.5 [&_svg]:shrink-0"
        data-slot="date-input-prefix"
      >
        {prefix}
      </span>
    ) : null;

  return (
    <UiDateInput
      className={mergePartClassName<DateInputState>(
        dateInputVariants({ size, variant }),
        className,
      )}
      locale={currentLocale}
      {...props}
    >
      {children ??
        (({ segments }) => (
          <>
            {prefixNode}
            {segments.map((segment) => (
              <DateInputSegment key={segment.key} labels={labels} segment={segment} />
            ))}
          </>
        ))}
    </UiDateInput>
  );
};
DateInput.displayName = "DateInput";

export type DateInputSegmentProps = UiDateInputSegmentProps & { labels?: DateSegmentLabels };

export function renderDateSegmentWithLabel(
  segment: UiDateInputSegmentProps["segment"],
  render: UiDateInputSegmentProps["render"],
  labels?: DateSegmentLabels,
  ariaLabel?: string,
): UiDateInputSegmentProps["render"] {
  if (segment.type === "literal") return render;

  const label = ariaLabel ?? labels?.[segment.type];
  if (label === undefined) return render;

  // The primitive owns the segment's accessible name until its final render slot.
  return (props, state) => renderElement("input", { ...props, "aria-label": label }, render, state);
}

export const DateInputSegment = ({
  "aria-label": ariaLabel,
  className,
  labels,
  render,
  segment,
  ...props
}: DateInputSegmentProps) => (
  <UiDateInputSegment
    className={mergePartClassName<DateInputSegmentState>(
      getSegmentClassName(segment.editable),
      className,
    )}
    render={renderDateSegmentWithLabel(segment, render, labels, ariaLabel)}
    segment={segment}
    {...props}
  />
);
DateInputSegment.displayName = "DateInputSegment";

export { createDateInputController } from "@ui-sdk/react/date-input";
export type {
  DateInputApi,
  DateInputChangeOptions,
  DateInputController,
  DateInputGranularity,
  DateInputOptions,
  DateInputPrimitive,
  DateInputSegmentData,
  DateInputSegmentState,
  DateInputSegmentType,
  DateInputState,
  DateInputValueChangeReason,
  DateMatcher,
  DateMatchers,
  HourCycle,
} from "@ui-sdk/react/date-input";
