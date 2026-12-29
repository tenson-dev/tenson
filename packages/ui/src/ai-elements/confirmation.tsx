"use client";

import { ShieldAlertIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

import { FormInterrupt, type FormInterruptProps } from "./form-interrupt";

export function Confirmation({
  changes,
  children,
  ...props
}: FormInterruptProps & {
  agentConfirm: NonNullable<FormInterruptProps["agentConfirm"]>;
  changes: readonly { label: string; before: string; after: string }[];
}) {
  return (
    <FormInterrupt
      className="border-amber-500/35 bg-amber-500/[0.03] dark:border-amber-400/30"
      icon={
        <HugeiconsIcon
          icon={ShieldAlertIcon}
          strokeWidth={2}
          className="size-3.5 text-amber-600 dark:text-amber-400"
        />
      }
      {...props}
    >
      {children}
      <div aria-live="polite" className="grid gap-1.5 text-xs empty:m-0 empty:p-0">
        {changes
          .filter(({ before, after }) => before !== after)
          .map(({ label, before, after }) => (
            <p
              key={label}
              className="rounded-lg border border-border/60 bg-muted/50 px-3 py-2 wrap-anywhere [&_ins]:font-medium [&_ins]:text-foreground [&_ins]:no-underline"
            >
              <span className="font-medium text-foreground">{label}:</span>{" "}
              <del className="text-muted-foreground">{before || "—"}</del> →{" "}
              <ins>{after || "—"}</ins>
            </p>
          ))}
      </div>
    </FormInterrupt>
  );
}
