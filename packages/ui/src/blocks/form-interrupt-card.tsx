"use client";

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

export interface FormInterruptCardProps {
  title: string;
  children: ReactNode;
  submitLabel: string;
  cancelLabel: string;
  disabled?: boolean;
  invalid?: boolean;
  onSubmit: () => void;
  onCancel: () => void;
}

export function FormInterruptCard({
  title,
  children,
  submitLabel,
  cancelLabel,
  disabled,
  invalid,
  onSubmit,
  onCancel,
}: FormInterruptCardProps) {
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      className="space-y-4 rounded-xl border bg-card p-4 text-sm text-card-foreground"
    >
      <h3 id={heading} className="font-semibold">
        {title}
      </h3>
      {children}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={disabled} onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button
          type="button"
          data-agent-confirm=""
          disabled={disabled || invalid}
          onClick={onSubmit}
        >
          {submitLabel}
        </Button>
      </div>
    </section>
  );
}

export function InterruptChoice({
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
