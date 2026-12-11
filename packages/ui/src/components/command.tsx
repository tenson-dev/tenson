"use client";

import { SearchIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import * as CommandPrimitive from "@ui-sdk/react/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { InputGroup, InputGroupAddon } from "@workspace/ui/components/input-group";
import { cn } from "cn";
import * as React from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { useListLabels } from "../lib/list-labels";
import { UiLocaleProvider, useUiLocale } from "../lib/locale";

function Command({
  className,
  locale,
  labels,
  announcement,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Command> & UiLabelProps<"list">) {
  const currentLocale = useUiLocale(locale);
  const text = useListLabels({ locale: currentLocale, labels });
  const { pending } = useUiLabels("state", { locale: currentLocale });
  return (
    <UiLocaleProvider locale={currentLocale}>
      <CommandPrimitive.Command
        announcement={announcement ?? text.announcement}
        pendingAnnouncement={pending}
        className={cn(
          "flex size-full flex-col overflow-hidden rounded-xl bg-popover p-1 text-popover-foreground",
          className,
        )}
        {...props}
      />
    </UiLocaleProvider>
  );
}

function CommandDialog({
  title,
  description,
  locale,
  labels,
  children,
  className,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children" | "labels" | "locale"> &
  UiLabelProps<"command"> & {
    title?: string;
    description?: string;
    className?: string;
    showCloseButton?: boolean;
    children: React.ReactNode;
  }) {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("command", { locale: currentLocale, labels });
  return (
    <UiLocaleProvider locale={currentLocale}>
      <Dialog {...props}>
        <DialogContent
          className={cn("top-1/3 translate-y-0 overflow-hidden rounded-xl! p-0", className)}
          showCloseButton={showCloseButton}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>{title ?? text.title}</DialogTitle>
            <DialogDescription>{description ?? text.description}</DialogDescription>
          </DialogHeader>
          {children}
        </DialogContent>
      </Dialog>
    </UiLocaleProvider>
  );
}

function CommandInput({
  className,
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandInput> & UiLabelProps<"command">) {
  const text = useUiLabels("command", { locale, labels });
  return (
    <div data-slot="command-input-wrapper" className="p-1 pb-0">
      <InputGroup className="h-9 bg-input/50">
        <CommandPrimitive.CommandInput
          aria-label={props.placeholder ?? text.search}
          placeholder={text.search}
          className={cn(
            "w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
          {...props}
        />
        <InputGroupAddon>
          <HugeiconsIcon icon={SearchIcon} strokeWidth={2} className="size-4 shrink-0 opacity-50" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandList>) {
  return (
    <CommandPrimitive.CommandList
      className={cn(
        "no-scrollbar max-h-72 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none",
        className,
      )}
      {...props}
    />
  );
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandEmpty>) {
  return (
    <CommandPrimitive.CommandEmpty
      className={cn("py-6 text-center text-sm text-muted-foreground empty:p-0", className)}
      {...props}
    />
  );
}

function CommandGroup({
  className,
  heading,
  children,
  ...props
}: Omit<React.ComponentProps<typeof CommandPrimitive.CommandGroup>, "children"> & {
  children?: React.ReactNode;
} & {
  heading?: React.ReactNode;
}) {
  return (
    <CommandPrimitive.CommandGroup
      className={cn(
        "overflow-hidden p-1.5 text-foreground **:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:py-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className,
      )}
      {...props}
    >
      {heading && (
        <CommandPrimitive.CommandGroupLabel cmdk-group-heading="">
          {heading}
        </CommandPrimitive.CommandGroupLabel>
      )}
      {children}
    </CommandPrimitive.CommandGroup>
  );
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandSeparator>) {
  return (
    <CommandPrimitive.CommandSeparator
      className={cn("my-1.5 h-px bg-border/50", className)}
      {...props}
    />
  );
}

function CommandItem({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof CommandPrimitive.CommandItem>, "children"> & {
  children?: React.ReactNode;
}) {
  return (
    <CommandPrimitive.CommandItem
      className={cn(
        "group/command-item relative flex cursor-default items-center gap-2 rounded-md px-3 py-2 text-sm font-medium outline-hidden select-none in-data-[slot=dialog-content]:rounded-xl data-highlighted:bg-muted data-highlighted:text-foreground data-selected:bg-muted data-selected:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-highlighted:*:[svg]:text-foreground data-selected:*:[svg]:text-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <HugeiconsIcon
        icon={Tick02Icon}
        strokeWidth={2}
        className="ml-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100"
      />
    </CommandPrimitive.CommandItem>
  );
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandShortcut>) {
  return (
    <CommandPrimitive.CommandShortcut
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-data-highlighted/command-item:text-foreground group-data-selected/command-item:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
