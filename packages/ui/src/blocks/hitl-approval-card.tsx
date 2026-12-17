"use client";

import { FormInterruptCard, type FormInterruptCardProps } from "./form-interrupt-card";

export function HitlApprovalCard({
  changes,
  children,
  ...props
}: FormInterruptCardProps & {
  changes: readonly { label: string; before: string; after: string }[];
}) {
  return (
    <FormInterruptCard {...props}>
      {children}
      <div aria-live="polite" className="grid gap-1 text-xs empty:m-0 empty:p-0">
        {changes
          .filter(({ before, after }) => before !== after)
          .map(({ label, before, after }) => (
            <p key={label} className="wrap-anywhere">
              {label}: <del className="text-muted-foreground">{before || "—"}</del> →{" "}
              <ins>{after || "—"}</ins>
            </p>
          ))}
      </div>
    </FormInterruptCard>
  );
}
