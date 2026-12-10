"use client";

import { ArrowRight01Icon, MoreHorizontalCircle01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { mergeProps, renderElement, type RenderProp } from "@ui-sdk/react/primitive";
import { cn } from "cn";
import * as React from "react";

import { type UiLabelProps, useUiLabels } from "../lib/labels";

function Breadcrumb({
  className,
  locale,
  labels,
  ...props
}: React.ComponentProps<"nav"> & UiLabelProps<"breadcrumb">) {
  const text = useUiLabels("breadcrumb", { locale, labels });
  return (
    <nav aria-label={text.navigation} data-slot="breadcrumb" className={cn(className)} {...props} />
  );
}

function BreadcrumbList({ className, ...props }: React.ComponentProps<"ol">) {
  return (
    <ol
      data-slot="breadcrumb-list"
      className={cn(
        "flex flex-wrap items-center gap-1.5 text-sm wrap-break-word text-muted-foreground sm:gap-2.5",
        className,
      )}
      {...props}
    />
  );
}

function BreadcrumbItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="breadcrumb-item"
      className={cn("inline-flex items-center gap-1.5", className)}
      {...props}
    />
  );
}

function BreadcrumbLink({
  className,
  render,
  ...props
}: React.ComponentProps<"a"> & { render?: RenderProp }) {
  return renderElement(
    "a",
    mergeProps(
      { "data-slot": "breadcrumb-link" },
      {
        className: cn("transition-colors hover:text-foreground", className),
      },
      props,
    ),
    render,
  );
}

function BreadcrumbPage({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="breadcrumb-page"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- WAI-ARIA breadcrumb current page uses a non-interactive <span role="link" aria-disabled="true">.
      role="link"
      aria-disabled="true"
      aria-current="page"
      className={cn("font-normal text-foreground", className)}
      {...props}
    />
  );
}

function BreadcrumbSeparator({ children, className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="breadcrumb-separator"
      role="presentation"
      aria-hidden="true"
      className={cn("[&>svg]:size-3.5", className)}
      {...props}
    >
      {children ?? <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} />}
    </li>
  );
}

function BreadcrumbEllipsis({
  className,
  locale,
  labels,
  ...props
}: React.ComponentProps<"span"> & UiLabelProps<"breadcrumb">) {
  const text = useUiLabels("breadcrumb", { locale, labels });
  return (
    <span
      data-slot="breadcrumb-ellipsis"
      role="presentation"
      aria-hidden="true"
      className={cn("flex size-5 items-center justify-center [&>svg]:size-4", className)}
      {...props}
    >
      <HugeiconsIcon icon={MoreHorizontalCircle01Icon} strokeWidth={2} />
      <span className="sr-only">{text.more}</span>
    </span>
  );
}

export {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
  BreadcrumbEllipsis,
};
