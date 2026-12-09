"use client";

import {
  SegmentedControl as UiSegmentedControl,
  SegmentedControlIndicator as UiSegmentedControlIndicator,
  SegmentedControlItem as UiSegmentedControlItem,
  type SegmentedControlIndicatorState,
  type SegmentedControlItemState,
  type SegmentedControlState,
} from "@ui-sdk/react/segmented-control";
import { cn } from "cn";
import { type ComponentProps } from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";

export function SegmentedControl<T extends string = string>({
  className,
  size = "default",
  fullWidth = false,
  ...props
}: ComponentProps<typeof UiSegmentedControl<T>> & {
  size?: "default" | "sm";
  fullWidth?: boolean;
}) {
  return (
    <UiSegmentedControl<T>
      data-full-width={fullWidth ? "true" : undefined}
      data-size={size}
      className={mergePartClassName<SegmentedControlState>(
        cn(
          "group/segmented-control relative isolate gap-0.5 rounded-lg bg-muted p-0.75 data-[orientation=vertical]:h-auto data-[orientation=vertical]:flex-col",
          size === "sm" ? "h-8" : "h-9",
          fullWidth ? "flex w-full" : "inline-flex w-fit",
        ),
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
        "pointer-events-none invisible absolute top-(--segmented-control-indicator-top) left-(--segmented-control-indicator-left) -z-10 h-(--segmented-control-indicator-height) w-(--segmented-control-indicator-width) rounded-md bg-background shadow-xs ring-1 ring-border ring-inset transition-[top,left,width,height] duration-200 ease-out motion-reduce:transition-none data-[activation-direction=none]:transition-none data-visible:visible",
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
        "inline-flex h-full items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap text-foreground/80 focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-foreground data-checked:text-foreground data-disabled:cursor-not-allowed data-disabled:opacity-50 not-data-disabled:hover:bg-foreground/5 group-data-[full-width=true]/segmented-control:flex-1 group-data-[orientation=vertical]/segmented-control:h-auto group-data-[orientation=vertical]/segmented-control:min-h-8 group-data-[orientation=vertical]/segmented-control:py-1 group-data-[size=sm]/segmented-control:px-2.5 group-data-[size=sm]/segmented-control:text-xs",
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
