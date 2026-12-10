"use client";

import { Loading03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";

import { type UiLabelProps, useUiLabels } from "../lib/labels";

function Spinner({
  className,
  locale,
  labels,
  ...props
}: Omit<React.ComponentProps<"svg">, "strokeWidth"> & UiLabelProps<"state">) {
  const text = useUiLabels("state", { locale, labels });
  return (
    <HugeiconsIcon
      icon={Loading03Icon}
      strokeWidth={2}
      data-slot="spinner"
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Spinner forwards ComponentProps<"svg">; <output> cannot accept SVG props.
      role="status"
      aria-label={text.loading}
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  );
}

export { Spinner };
