"use client";

import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  MoreHorizontalCircle01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button } from "@workspace/ui/components/button";
import { cn } from "cn";
import * as React from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";

function Pagination({
  className,
  locale,
  labels,
  ...props
}: React.ComponentProps<"nav"> & UiLabelProps<"pagination">) {
  const messages = useUiLabels("pagination", { locale, labels });
  return (
    <nav
      role="navigation"
      aria-label={messages.navigation}
      data-slot="pagination"
      className={cn("mx-auto flex w-full justify-center", className)}
      {...props}
    />
  );
}

function PaginationContent({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="pagination-content"
      className={cn("flex items-center gap-1", className)}
      {...props}
    />
  );
}

function PaginationItem({ ...props }: React.ComponentProps<"li">) {
  return <li data-slot="pagination-item" {...props} />;
}

type PaginationLinkProps = {
  isActive?: boolean;
} & Pick<React.ComponentProps<typeof Button>, "size"> &
  React.ComponentProps<"a">;

function PaginationLink({ className, isActive, size = "icon", ...props }: PaginationLinkProps) {
  return (
    <Button
      variant={isActive ? "outline" : "ghost"}
      size={size}
      className={cn(className)}
      render={
        <a
          aria-current={isActive ? "page" : undefined}
          data-slot="pagination-link"
          data-active={isActive}
          {...props}
        />
      }
    />
  );
}

function PaginationPrevious({
  className,
  text,
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof PaginationLink> & UiLabelProps<"pagination"> & { text?: string }) {
  const messages = useUiLabels("pagination", { locale, labels });
  return (
    <PaginationLink
      aria-label={messages.goPrevious}
      size="default"
      className={cn("pl-2!", className)}
      {...props}
    >
      <HugeiconsIcon icon={ArrowLeft01Icon} strokeWidth={2} data-icon="inline-start" />
      <span className="hidden sm:block">{text ?? messages.previous}</span>
    </PaginationLink>
  );
}

function PaginationNext({
  className,
  text,
  locale,
  labels,
  ...props
}: React.ComponentProps<typeof PaginationLink> & UiLabelProps<"pagination"> & { text?: string }) {
  const messages = useUiLabels("pagination", { locale, labels });
  return (
    <PaginationLink
      aria-label={messages.goNext}
      size="default"
      className={cn("pr-2!", className)}
      {...props}
    >
      <span className="hidden sm:block">{text ?? messages.next}</span>
      <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} data-icon="inline-end" />
    </PaginationLink>
  );
}

function PaginationEllipsis({
  className,
  locale,
  labels,
  ...props
}: React.ComponentProps<"span"> & UiLabelProps<"pagination">) {
  const messages = useUiLabels("pagination", { locale, labels });
  return (
    <span
      aria-hidden
      data-slot="pagination-ellipsis"
      className={cn(
        "flex size-9 items-center justify-center [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <HugeiconsIcon icon={MoreHorizontalCircle01Icon} strokeWidth={2} />
      <span className="sr-only">{messages.more}</span>
    </span>
  );
}

export {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
};
