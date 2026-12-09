import { cn } from "cn";
import * as React from "react";

export type DictBadgeVariant =
  | "default"
  | "secondary"
  | "success"
  | "warning"
  | "destructive"
  | "info";

const VARIANT_CLASSES: Record<DictBadgeVariant, string> = {
  default: "bg-primary/10 text-primary",
  secondary: "bg-muted text-muted-foreground",
  success: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  warning: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  destructive: "bg-red-500/15 text-red-700 dark:text-red-400",
  info: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
};

export interface DictBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: DictBadgeVariant;
}

export function DictBadge({ variant = "default", className, children, ...props }: DictBadgeProps) {
  const resolvedVariant: DictBadgeVariant = Object.hasOwn(VARIANT_CLASSES, variant)
    ? variant
    : "default";
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        VARIANT_CLASSES[resolvedVariant],
        className,
      )}
      data-slot="dict-badge"
      data-variant={resolvedVariant}
      {...props}
    >
      {children}
    </span>
  );
}
