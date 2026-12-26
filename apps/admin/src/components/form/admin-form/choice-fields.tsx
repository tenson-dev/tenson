import { Checkbox } from "@tenson/ui/components/checkbox";
import { RadioGroup as UiRadioGroup, RadioGroupItem } from "@tenson/ui/components/radio-group";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { Switch } from "@tenson/ui/components/switch";
import { cn } from "@tenson/ui/lib/utils";
import type { ComponentProps } from "react";

import { useFieldContext } from "./context";
import { type FieldPresentation, Control } from "./control";

export function SelectField<T extends string>({
  items,
  disabled,
  placeholder,
  size,
  className,
  value,
  onValueChange,
  ...presentation
}: FieldPresentation & {
  items: { value: T; label: string }[];
  disabled?: boolean;
  placeholder?: string;
  size?: ComponentProps<typeof SelectTrigger>["size"];
  className?: string;
  value?: T | null;
  onValueChange?: (next: T) => void;
}) {
  const field = useFieldContext<T | null | undefined>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <Select<T>
          disabled={disabled}
          items={items}
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) => {
            if (next === null) return;
            if (onValueChange) onValueChange(next);
            else field.handleChange(next);
          }}
          value={value === undefined ? (field.state.value ?? null) : value}
        >
          <SelectTrigger
            {...attrs}
            aria-required={presentation.required}
            className={cn("w-full", className)}
            size={size}
          >
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Control>
  );
}

export function Segmented<T extends string>({
  items,
  size,
  fullWidth,
  ...presentation
}: FieldPresentation & {
  items: readonly { value: T; label: string }[];
  size?: "sm" | "default";
  fullWidth?: boolean;
}) {
  const field = useFieldContext<T>();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <SegmentedControl<T>
          {...attrs}
          fullWidth={fullWidth}
          onValueChange={(next) => {
            if (next) field.handleChange(next);
          }}
          size={size}
          value={field.state.value}
        >
          <SegmentedControlIndicator />
          {items.map((item) => (
            <SegmentedControlItem key={item.value} value={item.value}>
              {item.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      )}
    </Control>
  );
}

export function SwitchField({
  disabled,
  ...presentation
}: FieldPresentation & { disabled?: boolean }) {
  const field = useFieldContext<boolean>();
  return (
    <Control {...presentation} horizontal>
      {(attrs) => (
        <Switch
          {...attrs}
          checked={field.state.value}
          disabled={disabled}
          onCheckedChange={field.handleChange}
        />
      )}
    </Control>
  );
}

export function CheckboxGroup<T extends string | number>({
  items,
  ...presentation
}: FieldPresentation & { items: readonly { value: T; label: string }[] }) {
  const field = useFieldContext<T[]>();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <div className="flex flex-wrap gap-2 rounded-lg border p-3">
          {items.map(({ value, label }) => {
            const checkboxId = `${attrs.id}-${value}`;
            return (
              <label
                className="flex cursor-pointer items-center gap-1.5 text-xs"
                htmlFor={checkboxId}
                key={value}
              >
                <Checkbox
                  checked={field.state.value.includes(value)}
                  id={checkboxId}
                  onCheckedChange={(checked) =>
                    field.handleChange((values) =>
                      checked === true
                        ? [...values, value]
                        : values.filter((item) => item !== value),
                    )
                  }
                />
                <span>{label}</span>
              </label>
            );
          })}
        </div>
      )}
    </Control>
  );
}

export function RadioGroupField<T extends string>({
  items,
  disabled,
  orientation = "vertical",
  className,
  ...presentation
}: FieldPresentation & {
  items: readonly { value: T; label: string; description?: string; disabled?: boolean }[];
  disabled?: boolean;
  orientation?: "horizontal" | "vertical";
  className?: string;
}) {
  const field = useFieldContext<T>();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <UiRadioGroup
          aria-describedby={attrs["aria-describedby"]}
          aria-invalid={attrs["aria-invalid"]}
          aria-labelledby={attrs["aria-labelledby"]}
          className={cn(
            orientation === "horizontal" ? "flex flex-wrap items-center gap-4" : "grid gap-2",
            className,
          )}
          disabled={disabled}
          name={field.name}
          onValueChange={(next) => {
            if (typeof next === "string") field.handleChange(next as T);
          }}
          value={field.state.value}
        >
          {items.map((item) => {
            const radioId = `${attrs.id}-${item.value}`;
            const itemDisabled = disabled || item.disabled;
            return (
              <label
                className={cn(
                  "flex items-start gap-2 text-sm",
                  itemDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                )}
                htmlFor={radioId}
                key={item.value}
              >
                <RadioGroupItem
                  className="mt-0.5"
                  disabled={itemDisabled}
                  id={radioId}
                  value={item.value}
                />
                <span className="space-y-0.5 text-start">
                  <span className="block font-medium text-foreground">{item.label}</span>
                  {item.description ? (
                    <span className="block text-xs text-muted-foreground">{item.description}</span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </UiRadioGroup>
      )}
    </Control>
  );
}
