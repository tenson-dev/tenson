"use client";

import * as TabsPrimitive from "@ui-sdk/react/tabs";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import * as React from "react";

import { mergePartClassName } from "../lib/merge-part-class-name";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Tabs>) {
  return (
    <TabsPrimitive.Tabs
      orientation={orientation}
      className={mergePartClassName("group/tabs flex gap-2 data-horizontal:flex-col", className)}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-full p-1 text-muted-foreground group-data-horizontal/tabs:h-9 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col group-data-vertical/tabs:rounded-xl data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "relative gap-1 bg-transparent data-horizontal:py-0 data-vertical:px-0",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  children,
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsList> & VariantProps<typeof tabsListVariants>) {
  const withIndicator = (tabs: React.ReactNode) => (
    <>
      {tabs}
      {variant === "line" && (
        // 首次测量前隐藏指示器，测量后直接对齐选中项，避免入场跳动。
        <TabsPrimitive.TabsIndicator
          aria-hidden="true"
          className="pointer-events-none invisible absolute bg-foreground transition-[left,top,width,height] duration-200 ease-out data-visible:visible data-[activation-direction=none]:transition-none motion-reduce:transition-none data-horizontal:bottom-0 data-horizontal:left-(--active-tab-left) data-horizontal:h-0.5 data-horizontal:w-(--active-tab-width) data-vertical:top-(--active-tab-top) data-vertical:right-0 data-vertical:h-(--active-tab-height) data-vertical:w-0.5"
        />
      )}
    </>
  );

  return (
    <TabsPrimitive.TabsList
      data-variant={variant}
      className={mergePartClassName(tabsListVariants({ variant }), className)}
      {...props}
    >
      {typeof children === "function"
        ? (state) => withIndicator(children(state))
        : withIndicator(children)}
    </TabsPrimitive.TabsList>
  );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.TabsTab>) {
  return (
    <TabsPrimitive.TabsTab
      className={mergePartClassName(
        cn(
          "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-2 rounded-full border border-transparent! px-3 py-1 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start group-data-vertical/tabs:rounded-xl group-data-vertical/tabs:px-3 group-data-vertical/tabs:py-1.5 hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 aria-disabled:pointer-events-none aria-disabled:opacity-50 motion-reduce:transition-none dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-selected:bg-transparent dark:group-data-[variant=line]/tabs-list:data-selected:border-transparent dark:group-data-[variant=line]/tabs-list:data-selected:bg-transparent group-data-[variant=line]/tabs-list:data-horizontal:h-full",
          "data-selected:bg-background data-selected:text-foreground dark:data-selected:border-input dark:data-selected:bg-input/30 dark:data-selected:text-foreground",
        ),
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsPanel>) {
  return (
    <TabsPrimitive.TabsPanel
      className={mergePartClassName("flex-1 text-sm outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, tabsListVariants, TabsTrigger };
