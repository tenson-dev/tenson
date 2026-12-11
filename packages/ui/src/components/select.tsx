"use client";

import { UnfoldMoreIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import * as SelectPrimitive from "@ui-sdk/react/select";
import * as React from "react";

import type { UiLabelProps } from "../lib/labels";
import { useListLabels } from "../lib/list-labels";
import { UiLocaleProvider, useUiLocale } from "../lib/locale";
import { mergePartClassName } from "../lib/merge-part-class-name";

function Select<T = string, Multiple extends boolean | undefined = false>({
  locale,
  labels,
  announcement,
  ...props
}: SelectPrimitive.SelectProps<T, Multiple> & UiLabelProps<"list">) {
  const currentLocale = useUiLocale(locale);
  const text = useListLabels({ locale: currentLocale, labels });
  return (
    <UiLocaleProvider locale={currentLocale}>
      <SelectPrimitive.Select<T, Multiple>
        {...(props as SelectPrimitive.SelectProps<T, Multiple>)}
        announcement={announcement ?? text.announcement}
      />
    </UiLocaleProvider>
  );
}

function SelectGroup({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectGroup>) {
  return (
    <SelectPrimitive.SelectGroup
      className={mergePartClassName("scroll-my-1.5", className)}
      {...props}
    />
  );
}

function SelectValue({
  className,
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectValue> & UiLabelProps<"list">) {
  const text = useListLabels({ locale, labels });
  return (
    <SelectPrimitive.SelectValue
      getMoreLabel={text.more}
      className={mergePartClassName("flex flex-1 text-left", className)}
      {...props}
    />
  );
}

function SelectTrigger({
  className,
  size = "default",
  variant = "default",
  children,
  ...props
}: Omit<React.ComponentProps<typeof SelectPrimitive.SelectTrigger>, "children"> & {
  children?: React.ReactNode;
  size?: "sm" | "default";
  variant?: "default" | "filled";
}) {
  return (
    <SelectPrimitive.SelectTrigger
      data-size={size}
      data-variant={variant}
      className={mergePartClassName(
        `flex w-fit items-center justify-between gap-1.5 rounded-lg border px-3 py-2 text-sm whitespace-nowrap transition-[color,box-shadow,background-color] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 ${
          variant === "filled"
            ? "border-transparent bg-input/50"
            : "border-input bg-background shadow-xs"
        }`,
        className,
      )}
      {...props}
    >
      {children}
      <HugeiconsIcon
        icon={UnfoldMoreIcon}
        strokeWidth={2}
        className="pointer-events-none size-4 text-muted-foreground"
      />
    </SelectPrimitive.SelectTrigger>
  );
}

function SelectContent({
  className,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = false,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectContent>) {
  return (
    <SelectPrimitive.SelectContent
      side={side}
      sideOffset={sideOffset}
      align={align}
      alignOffset={alignOffset}
      alignItemWithTrigger={alignItemWithTrigger}
      data-align-trigger={alignItemWithTrigger}
      className={mergePartClassName(
        "relative max-h-(--available-height) w-fit max-w-(--available-width) min-w-(--anchor-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1.5 text-popover-foreground shadow-lg ring-1 ring-foreground/5 transition-[opacity,scale,translate] duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 data-[align-trigger=true]:transition-none data-[side=bottom]:data-starting-style:-translate-y-2 data-[side=left]:data-starting-style:translate-x-2 data-[side=right]:data-starting-style:-translate-x-2 data-[side=top]:data-starting-style:translate-y-2 motion-reduce:transition-none dark:ring-foreground/10",
        className,
      )}
      {...props}
    />
  );
}

function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectGroupLabel>) {
  return (
    <SelectPrimitive.SelectGroupLabel
      className={mergePartClassName("px-3 py-2.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function SelectItem({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SelectPrimitive.SelectItem>, "children"> & {
  children?: React.ReactNode;
}) {
  return (
    <SelectPrimitive.SelectItem
      className={mergePartClassName(
        "relative flex w-full cursor-default items-center gap-2.5 rounded-md py-2 pr-8 pl-3 text-sm font-medium outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.SelectItemText className="min-w-0 flex-1 truncate has-[svg]:flex has-[svg]:items-center has-[svg]:gap-2">
        {children}
      </SelectPrimitive.SelectItemText>
      <SelectPrimitive.SelectItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="pointer-events-none" />
      </SelectPrimitive.SelectItemIndicator>
    </SelectPrimitive.SelectItem>
  );
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.SelectSeparator>) {
  return (
    <SelectPrimitive.SelectSeparator
      className={mergePartClassName("pointer-events-none -mx-1.5 my-1.5 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
