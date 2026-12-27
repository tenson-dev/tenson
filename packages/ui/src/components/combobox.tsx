"use client";

import { ArrowDown01Icon, Cancel01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@tenson/ui/components/button";
import { InputGroup, InputGroupAddon, InputGroupButton } from "@tenson/ui/components/input-group";
import * as ComboboxPrimitive from "@ui-sdk/react/combobox";
import { cn } from "cn";
import * as React from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { useListLabels } from "../lib/list-labels";
import { UiLocaleProvider, useUiLocale } from "../lib/locale";

function Combobox<T = string, Multiple extends boolean | undefined = false>({
  locale,
  labels,
  announcement,
  ...props
}: ComboboxPrimitive.ComboboxProps<T, Multiple> & UiLabelProps<"list">) {
  const currentLocale = useUiLocale(locale);
  const text = useListLabels({ locale: currentLocale, labels });
  return (
    <UiLocaleProvider locale={currentLocale}>
      <ComboboxPrimitive.Combobox<T, Multiple>
        {...(props as ComboboxPrimitive.ComboboxProps<T, Multiple>)}
        announcement={announcement ?? text.announcement}
      />
    </UiLocaleProvider>
  );
}

// The SDK erases the root item type in context, so render slots specify it independently.
type ComboboxSelection<T, Multiple extends boolean> = Multiple extends true ? T[] : T | null;

function ComboboxValue<T = string, Multiple extends boolean = false>({
  children,
  locale,
  labels,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.ComboboxValue>, "children"> &
  UiLabelProps<"list"> & {
    children?: React.ReactNode | ((value: ComboboxSelection<T, Multiple>) => React.ReactNode);
  }) {
  const text = useListLabels({ locale, labels });
  return (
    <ComboboxPrimitive.ComboboxValue getMoreLabel={text.more} {...props}>
      {typeof children === "function"
        ? (state) => children(state.value as ComboboxSelection<T, Multiple>)
        : children}
    </ComboboxPrimitive.ComboboxValue>
  );
}

function ComboboxTrigger({
  className,
  children,
  locale,
  labels,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.ComboboxTrigger>, "children"> &
  UiLabelProps<"combobox"> & {
    children?: React.ReactNode;
  }) {
  const text = useUiLabels("combobox", { locale, labels });
  return (
    <ComboboxPrimitive.ComboboxTrigger
      aria-label={text.show}
      className={cn("[&_svg:not([class*='size-'])]:size-4", className)}
      {...props}
    >
      {children}
      <HugeiconsIcon
        icon={ArrowDown01Icon}
        strokeWidth={2}
        className="pointer-events-none size-4 text-muted-foreground"
      />
    </ComboboxPrimitive.ComboboxTrigger>
  );
}

function ComboboxClear({
  className,
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxClear> & UiLabelProps<"combobox">) {
  const text = useUiLabels("combobox", { locale, labels });
  return (
    <ComboboxPrimitive.ComboboxClear
      aria-label={text.clear}
      render={<InputGroupButton variant="ghost" size="icon-xs" />}
      className={cn(className)}
      {...props}
    >
      <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} className="pointer-events-none" />
    </ComboboxPrimitive.ComboboxClear>
  );
}

function ComboboxInput({
  className,
  children,
  disabled = false,
  showTrigger = true,
  showClear = false,
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxInput> &
  UiLabelProps<"combobox"> & {
    children?: React.ReactNode;
    showTrigger?: boolean;
    showClear?: boolean;
  }) {
  const text = useUiLabels("combobox", { locale, labels });
  return (
    <InputGroup className={cn("w-auto", className)}>
      <ComboboxPrimitive.ComboboxInput
        disabled={disabled}
        render={
          <input
            data-slot="input-group-control"
            className="h-9 w-full min-w-0 flex-1 rounded-none border-0 border-transparent bg-transparent px-3 py-1 text-base shadow-none ring-0 transition-[color,box-shadow,background-color] outline-none file:h-7 file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-0 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-0 aria-invalid:ring-destructive/20 md:text-sm dark:bg-transparent dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40"
          />
        }
        {...props}
      />
      <InputGroupAddon align="inline-end">
        {showTrigger && (
          <ComboboxPrimitive.ComboboxTrigger
            aria-label={text.show}
            render={<InputGroupButton size="icon-xs" variant="ghost" />}
            className="group-has-data-[slot=combobox-clear]/input-group:hidden data-pressed:bg-transparent [&_svg:not([class*='size-'])]:size-4"
            disabled={disabled}
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              strokeWidth={2}
              className="pointer-events-none size-4 text-muted-foreground"
            />
          </ComboboxPrimitive.ComboboxTrigger>
        )}
        {showClear && <ComboboxClear disabled={disabled} locale={locale} labels={labels} />}
      </InputGroupAddon>
      {children}
    </InputGroup>
  );
}

function ComboboxContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.ComboboxContent>, "anchor"> & {
  anchor?:
    | React.ComponentProps<typeof ComboboxPrimitive.ComboboxContent>["anchor"]
    | React.RefObject<HTMLElement | null>;
}) {
  // UI SDK registers the popup height without inheritance, so the list needs an inheritable alias.
  return (
    <ComboboxPrimitive.ComboboxContent
      side={side}
      sideOffset={sideOffset}
      align={align}
      alignOffset={alignOffset}
      anchor={
        typeof anchor === "object" && anchor !== null && "current" in anchor
          ? anchor.current
          : anchor
      }
      data-chips={!!anchor}
      className={cn(
        // An interrupted entrance should fade out from its current opacity.
        "group/combobox-content relative max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-[calc(var(--anchor-width)+--spacing(7))] origin-(--transform-origin) overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-lg ring-1 ring-foreground/5 transition-[opacity,scale,translate] duration-100 [--combobox-list-available-height:var(--available-height)] data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 data-[chips=true]:min-w-(--anchor-width) data-[side=bottom]:data-starting-style:-translate-y-2 data-[side=left]:data-starting-style:translate-x-2 data-[side=right]:data-starting-style:-translate-x-2 data-[side=top]:data-starting-style:translate-y-2 *:data-[slot=input-group]:m-1.5 *:data-[slot=input-group]:mb-0 *:data-[slot=input-group]:h-8 *:data-[slot=input-group]:border-input/30 *:data-[slot=input-group]:bg-input/50 *:data-[slot=input-group]:shadow-none dark:ring-foreground/10",
        className,
      )}
      {...props}
    />
  );
}

type ComboboxEntry = ComboboxPrimitive.ComboboxContentState["items"][number];

function ComboboxList<T extends ComboboxEntry = ComboboxEntry>({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.ComboboxList>, "children"> & {
  children?: React.ReactNode | ((item: T, index: number) => React.ReactNode);
}) {
  return (
    <ComboboxPrimitive.ComboboxList
      className={cn(
        "no-scrollbar max-h-[min(calc(--spacing(72)---spacing(9)),calc(var(--combobox-list-available-height)---spacing(9)))] scroll-py-1.5 overflow-y-auto overscroll-contain p-1.5 data-empty:p-0",
        className,
      )}
      {...props}
    >
      {typeof children === "function"
        ? (state) => state.items.map((item, index) => children(item as T, index))
        : children}
    </ComboboxPrimitive.ComboboxList>
  );
}

function ComboboxItem({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.ComboboxItem>, "children"> & {
  children?: React.ReactNode;
}) {
  return (
    <ComboboxPrimitive.ComboboxItem
      className={cn(
        "relative flex w-full cursor-default items-center gap-2.5 rounded-md py-2 ps-3 pe-8 text-sm font-medium outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <ComboboxPrimitive.ComboboxItemIndicator className="pointer-events-none absolute end-2 flex size-4 items-center justify-center">
        <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="pointer-events-none" />
      </ComboboxPrimitive.ComboboxItemIndicator>
    </ComboboxPrimitive.ComboboxItem>
  );
}

function ComboboxGroup({
  className,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxGroup>) {
  return <ComboboxPrimitive.ComboboxGroup className={cn(className)} {...props} />;
}

function ComboboxLabel({
  className,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxGroupLabel>) {
  return (
    <ComboboxPrimitive.ComboboxGroupLabel
      className={cn("px-3 py-2.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function ComboboxEmpty({
  className,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxEmpty>) {
  return (
    <ComboboxPrimitive.ComboboxEmpty
      className={cn(
        "hidden w-full justify-center py-2 text-center text-sm text-muted-foreground group-data-empty/combobox-content:flex",
        className,
      )}
      {...props}
    />
  );
}

function ComboboxSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxSeparator>) {
  return (
    <ComboboxPrimitive.ComboboxSeparator
      className={cn("-mx-1.5 my-1.5 h-px bg-border", className)}
      {...props}
    />
  );
}

function ComboboxChips({
  className,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxChips>) {
  return (
    <ComboboxPrimitive.ComboboxChips
      className={cn(
        "flex min-h-9 flex-wrap items-center gap-1.5 rounded-xl border border-transparent bg-input/50 bg-clip-padding px-3 py-1.5 text-sm transition-[color,box-shadow,background-color] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30 has-aria-invalid:border-destructive has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20 has-data-[slot=combobox-chip]:px-1.5 dark:has-aria-invalid:border-destructive/50 dark:has-aria-invalid:ring-destructive/40",
        className,
      )}
      {...props}
    />
  );
}

function ComboboxChip({
  className,
  children,
  showRemove = true,
  locale,
  labels,
  ...props
}: Omit<React.ComponentProps<typeof ComboboxPrimitive.ComboboxChip>, "children"> &
  UiLabelProps<"combobox"> & {
    children?: React.ReactNode;
  } & {
    showRemove?: boolean;
  }) {
  const text = useUiLabels("combobox", { locale, labels });
  return (
    <ComboboxPrimitive.ComboboxChip
      className={cn(
        "flex h-[calc(--spacing(5.5))] w-fit items-center justify-center gap-1 rounded-xl bg-input px-2 text-xs font-medium whitespace-nowrap text-foreground has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-disabled:opacity-50 has-data-[slot=combobox-chip-remove]:pe-0 dark:bg-input/60",
        className,
      )}
      {...props}
    >
      {children}
      {showRemove && (
        <ComboboxPrimitive.ComboboxChipRemove
          render={<Button variant="ghost" size="icon-xs" />}
          className="-ms-1 opacity-50 hover:opacity-100"
          aria-label={text.remove}
        >
          <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} className="pointer-events-none" />
        </ComboboxPrimitive.ComboboxChipRemove>
      )}
    </ComboboxPrimitive.ComboboxChip>
  );
}

function ComboboxChipsInput({
  className,
  ...props
}: React.ComponentProps<typeof ComboboxPrimitive.ComboboxInput>) {
  return (
    <ComboboxPrimitive.ComboboxInput
      className={cn("min-w-16 flex-1 outline-none", className)}
      {...props}
    />
  );
}

function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}

export {
  Combobox,
  ComboboxInput,
  ComboboxContent,
  ComboboxList,
  ComboboxItem,
  ComboboxGroup,
  ComboboxLabel,
  ComboboxEmpty,
  ComboboxSeparator,
  ComboboxChips,
  ComboboxChip,
  ComboboxChipsInput,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor,
};
