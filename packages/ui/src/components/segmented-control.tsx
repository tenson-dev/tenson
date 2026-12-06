"use client";

import {
  SegmentedControl as UiSegmentedControl,
  SegmentedControlIndicator as UiSegmentedControlIndicator,
  type SegmentedControlIndicatorState,
  SegmentedControlItem as UiSegmentedControlItem,
  type SegmentedControlItemState,
  type SegmentedControlState,
} from "@ui-sdk/react/segmented-control";
import { type ComponentProps } from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";

export function SegmentedControl<T extends string = string>({
  className,
  ...props
}: ComponentProps<typeof UiSegmentedControl<T>>) {
  return (
    <UiSegmentedControl<T>
      className={mergePartClassName<SegmentedControlState>(
        "relative isolate inline-flex gap-0.5 rounded-lg bg-muted p-1 data-[orientation=vertical]:flex-col",
        className,
      )}
      {...props}
    />
  );
}

export function SegmentedControlIndicator({
  className,
  ...props
}: ComponentProps<typeof UiSegmentedControlIndicator>) {
  // 原语完成测量后才提供定位变量并设置 data-visible。
  return (
    <UiSegmentedControlIndicator
      className={mergePartClassName<SegmentedControlIndicatorState>(
        "pointer-events-none invisible absolute top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) -z-10 h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width) rounded-md bg-background ring-1 ring-muted-foreground ring-inset transition-[top,left,width,height] duration-200 ease-out motion-reduce:transition-none data-[activation-direction=none]:transition-none data-visible:visible",
        className,
      )}
      {...props}
    />
  );
}

export function SegmentedControlItem({
  className,
  ...props
}: ComponentProps<typeof UiSegmentedControlItem>) {
  return (
    <UiSegmentedControlItem
      className={mergePartClassName<SegmentedControlItemState>(
        "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap text-foreground/80 focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-foreground data-checked:text-foreground data-disabled:cursor-not-allowed data-disabled:opacity-50 not-data-disabled:hover:bg-foreground/5",
        className,
      )}
      {...props}
    />
  );
}

export { createSegmentedControlController } from "@ui-sdk/react/segmented-control";
export type {
  SegmentedControlChangeOptions,
  SegmentedControlController,
  SegmentedControlOrientation,
  SegmentedControlValueChangeReason,
} from "@ui-sdk/react/segmented-control";
