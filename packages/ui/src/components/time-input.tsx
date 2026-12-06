"use client";

import {
  TimeInput as UiTimeInput,
  TimeInputSegment as UiTimeInputSegment,
  type TimeInputSegmentState,
  type TimeInputState,
} from "@ui-sdk/react/time-input";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";
import { getSegmentClassName } from "../lib/segmented-input-styles";
import { dateInputVariants } from "./date-input";

export type TimeInputProps = ComponentProps<typeof UiTimeInput> &
  VariantProps<typeof dateInputVariants>;

export function TimeInput({
  children,
  className,
  locale = "zh-CN",
  size,
  variant,
  ...props
}: TimeInputProps) {
  return (
    <UiTimeInput
      className={mergePartClassName<TimeInputState>(
        dateInputVariants({ size, variant }),
        className,
      )}
      locale={locale}
      {...props}
    >
      {children ??
        (({ segments }) =>
          segments.map((segment) => <TimeInputSegment key={segment.key} segment={segment} />))}
    </UiTimeInput>
  );
}

export type TimeInputSegmentProps = ComponentProps<typeof UiTimeInputSegment>;

export function TimeInputSegment({ className, segment, ...props }: TimeInputSegmentProps) {
  return (
    <UiTimeInputSegment
      className={mergePartClassName<TimeInputSegmentState>(
        getSegmentClassName(segment.editable),
        className,
      )}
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
