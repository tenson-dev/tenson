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
        line: "gap-1 bg-transparent data-horizontal:py-0 data-vertical:px-0",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

const LineTabsContext = React.createContext(false);

function TabsList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsList> & VariantProps<typeof tabsListVariants>) {
  return (
    <LineTabsContext value={variant === "line"}>
      <TabsPrimitive.TabsList
        data-variant={variant}
        className={mergePartClassName(tabsListVariants({ variant }), className)}
        {...props}
      />
    </LineTabsContext>
  );
}

function TabsTrigger({
  children,
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.TabsTab>) {
  const line = React.useContext(LineTabsContext);
  return (
    <TabsPrimitive.TabsTab
      className={mergePartClassName(
        cn(
          "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-2 rounded-full border border-transparent! px-3 py-1 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start group-data-vertical/tabs:rounded-xl group-data-vertical/tabs:px-3 group-data-vertical/tabs:py-1.5 hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          "data-selected:text-foreground dark:data-selected:text-foreground",
          line
            ? "bg-transparent data-horizontal:h-full"
            : "data-selected:bg-background dark:data-selected:border-input dark:data-selected:bg-input/30",
        ),
        className,
      )}
      {...props}
    >
      {line
        ? (state) => (
            <>
              {typeof children === "function" ? children(state) : children}
              {/* 让指示器与选中态在同一次渲染中切换，避免受控导航后仍显示旧坐标。 */}
              {state.selected && (
                <span
                  aria-hidden="true"
                  data-slot="tabs-indicator"
                  className="pointer-events-none absolute bg-foreground group-data-horizontal/tabs-list:-inset-x-px group-data-horizontal/tabs-list:-bottom-px group-data-horizontal/tabs-list:h-0.5 group-data-vertical/tabs-list:-inset-y-px group-data-vertical/tabs-list:-right-px group-data-vertical/tabs-list:w-0.5"
                />
              )}
            </>
          )
        : children}
    </TabsPrimitive.TabsTab>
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
