"use client";

import {
  Timeline as TimelineRoot,
  TimelineConnector as TimelineConnectorPrimitive,
  TimelineDescription as TimelineDescriptionPrimitive,
  TimelineItem as TimelineItemPrimitive,
  TimelineMarker as TimelineMarkerPrimitive,
  TimelineTime as TimelineTimePrimitive,
  TimelineTitle as TimelineTitlePrimitive,
} from "@ui-sdk/react/timeline";
import type { ComponentProps } from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";

export type TimelineProps = ComponentProps<typeof TimelineRoot>;

export const Timeline = ({ className, ...props }: TimelineProps) => (
  <TimelineRoot
    className={mergePartClassName(
      "w-full min-w-0 text-sm text-foreground data-[orientation=horizontal]:grid data-[orientation=horizontal]:auto-cols-fr data-[orientation=horizontal]:grid-flow-col",
      className,
    )}
    {...props}
  />
);

export type TimelineItemProps = ComponentProps<typeof TimelineItemPrimitive>;

export const TimelineItem = ({ className, ...props }: TimelineItemProps) => (
  <TimelineItemPrimitive
    className={mergePartClassName(
      [
        "group/timeline-item relative grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 rounded-lg pb-5 data-last:pb-0",
        "[&>:not([data-slot=timeline-marker],[data-slot=timeline-connector])]:col-start-2",
        "data-[orientation=horizontal]:grid-cols-[minmax(0,1fr)] data-[orientation=horizontal]:grid-rows-[1.25rem_auto] data-[orientation=horizontal]:pe-2 data-[orientation=horizontal]:pb-0",
        "data-[orientation=horizontal]:[&>:not([data-slot=timeline-marker],[data-slot=timeline-connector])]:col-start-1",
        "focus-visible:ring-2 focus-visible:ring-foreground/60 focus-visible:ring-inset focus-visible:outline-hidden",
      ].join(" "),
      className,
    )}
    {...props}
  />
);

export type TimelineMarkerProps = ComponentProps<typeof TimelineMarkerPrimitive>;

export const TimelineMarker = ({ className, ...props }: TimelineMarkerProps) => (
  <TimelineMarkerPrimitive
    className={mergePartClassName(
      [
        "relative z-1 col-start-1 row-start-1 mt-0.5 flex size-4 items-center justify-center rounded-full border-2 border-muted-foreground bg-background [&_svg]:size-2.5",
        "data-complete:border-primary data-complete:bg-primary data-complete:text-primary-foreground data-current:border-primary data-current:ring-2 data-current:ring-primary/25",
      ].join(" "),
      className,
    )}
    {...props}
  />
);

export type TimelineConnectorProps = ComponentProps<typeof TimelineConnectorPrimitive>;

export const TimelineConnector = ({ className, ...props }: TimelineConnectorProps) => (
  <TimelineConnectorPrimitive
    className={mergePartClassName(
      [
        "pointer-events-none absolute inset-s-2 top-2.5 -bottom-2.5 w-px bg-border group-data-last/timeline-item:hidden",
        "data-[orientation=horizontal]:-inset-e-2 data-[orientation=horizontal]:bottom-auto data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-auto",
      ].join(" "),
      className,
    )}
    {...props}
  />
);

export type TimelineTitleProps = ComponentProps<typeof TimelineTitlePrimitive>;

export const TimelineTitle = ({ className, ...props }: TimelineTitleProps) => (
  <TimelineTitlePrimitive
    className={mergePartClassName("font-medium wrap-break-word", className)}
    {...props}
  />
);

export type TimelineTimeProps = ComponentProps<typeof TimelineTimePrimitive>;

export const TimelineTime = ({ className, ...props }: TimelineTimeProps) => (
  <TimelineTimePrimitive
    className={mergePartClassName("text-xs text-muted-foreground tabular-nums", className)}
    {...props}
  />
);

export type TimelineDescriptionProps = ComponentProps<typeof TimelineDescriptionPrimitive>;

export const TimelineDescription = ({ className, ...props }: TimelineDescriptionProps) => (
  <TimelineDescriptionPrimitive
    className={mergePartClassName("text-sm wrap-break-word text-muted-foreground", className)}
    {...props}
  />
);

export { createTimelineController } from "@ui-sdk/react/timeline";
export type {
  TimelineApi,
  TimelineConnectorState,
  TimelineController,
  TimelineDescriptionState,
  TimelineItemState,
  TimelineMarkerState,
  TimelineOptions,
  TimelineOrientation,
  TimelinePrimitive,
  TimelineState,
  TimelineStatus,
  TimelineTimeState,
  TimelineTitleState,
} from "@ui-sdk/react/timeline";
