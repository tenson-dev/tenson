"use client";

import {
  TimeInput as UiTimeInput,
  TimeInputSegment as UiTimeInputSegment,
  type TimeInputSegmentState,
  type TimeInputState,
} from "@ui-sdk/react/time-input";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { useUiLocale } from "../lib/locale";
import { mergePartClassName } from "../lib/merge-part-class-name";
import { getSegmentClassName } from "../lib/segmented-input-styles";
import {
  type DateSegmentLabels,
  dateInputVariants,
  renderDateSegmentWithLabel,
} from "./date-input";

export type TimeInputProps = ComponentProps<typeof UiTimeInput> &
  VariantProps<typeof dateInputVariants> & { labels?: DateSegmentLabels };

export function TimeInput({
  children,
  className,
  labels,
  locale,
  size,
  variant,
  ...props
}: TimeInputProps) {
  const currentLocale = useUiLocale(locale);
  return (
    <UiTimeInput
      className={mergePartClassName<TimeInputState>(
        dateInputVariants({ size, variant }),
        className,
      )}
      locale={currentLocale}
      {...props}
    >
      {children ??
        (({ segments }) =>
          segments.map((segment) => (
            <TimeInputSegment key={segment.key} labels={labels} segment={segment} />
          )))}
    </UiTimeInput>
  );
}

export type TimeInputSegmentProps = ComponentProps<typeof UiTimeInputSegment> & {
  labels?: DateSegmentLabels;
};

export function TimeInputSegment({
  "aria-label": ariaLabel,
  className,
  labels,
  render,
  segment,
  ...props
}: TimeInputSegmentProps) {
  return (
    <UiTimeInputSegment
      className={mergePartClassName<TimeInputSegmentState>(
        getSegmentClassName(segment.editable),
        className,
      )}
      render={renderDateSegmentWithLabel(segment, render, labels, ariaLabel)}
      segment={segment}
      {...props}
    />
  );
}

export { createTimeInputController } from "@ui-sdk/react/time-input";
export type {
  HourCycle,
  TimeInputApi,
  TimeInputChangeOptions,
  TimeInputController,
  TimeInputGranularity,
  TimeInputOptions,
  TimeInputPrimitive,
  TimeInputSegmentData,
  TimeInputSegmentState,
  TimeInputSegmentType,
  TimeInputState,
  TimeInputValueChangeReason,
} from "@ui-sdk/react/time-input";
