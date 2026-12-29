"use client";

import { CheckListIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ReactNode, useId } from "react";

import { Button } from "../components/button";
import { Field, FieldLabel, FieldTitle } from "../components/field";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "../components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select";
import { cn } from "../lib/utils";

export interface FormInterruptProps {
  title: string;
  children: ReactNode;
  submitLabel: string;
  cancelLabel: string;
  // An approval's secondary action records a rejection. An ordinary form only cancels.
  agentConfirm?: { submit: string; cancel: string };
  disabled?: boolean;
  invalid?: boolean;
  icon?: ReactNode;
  badge?: ReactNode;
  className?: string;
  onSubmit: () => void;
  onCancel: () => void;
}

export function FormInterrupt({
  title,
  children,
  submitLabel,
  cancelLabel,
  agentConfirm,
  disabled,
  invalid,
  icon,
  badge,
  className,
  onSubmit,
  onCancel,
}: FormInterruptProps) {
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      className={cn(
        "space-y-4 rounded-xl border border-border/80 bg-card p-4 text-sm text-card-foreground shadow-xs",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
          >
            {icon ?? <HugeiconsIcon icon={CheckListIcon} strokeWidth={2} className="size-3.5" />}
          </span>
          <h3 id={heading} className="font-semibold">
            {title}
          </h3>
        </div>
        {badge}
      </div>
      {children}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          data-agent-confirm={agentConfirm?.cancel}
          onClick={onCancel}
        >
          {cancelLabel}
        </Button>
        <Button
          type="button"
          size="sm"
          data-agent-confirm={agentConfirm?.submit ?? title}
          disabled={disabled || invalid}
          onClick={onSubmit}
        >
          {submitLabel}
        </Button>
      </div>
    </section>
  );
}

export function FormInterruptChoice({
  label,
  items,
  value,
  onChange,
  disabled,
  segmented,
}: {
  label: string;
  items: { value: string; label: string }[];
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  segmented?: boolean;
}) {
  const id = useId();
  const select = (next: string | null) => {
    if (next) onChange(next);
  };
  return segmented ? (
    <Field>
      <FieldTitle id={id}>{label}</FieldTitle>
      <SegmentedControl
        aria-labelledby={id}
        disabled={disabled}
        value={value}
        onValueChange={select}
        fullWidth
      >
        <SegmentedControlIndicator />
        {items.map((item) => (
          <SegmentedControlItem key={item.value} value={item.value}>
            {item.label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </Field>
  ) : (
    <Field>
      <FieldLabel htmlFor={id} required>
        {label}
      </FieldLabel>
      <Select items={items} value={value} onValueChange={select} disabled={disabled} required>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={label} />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
