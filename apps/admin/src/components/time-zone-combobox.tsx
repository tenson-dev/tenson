import { isTimeZone, SUPPORTED_TIME_ZONES } from "@workspace/shared/i18n";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@workspace/ui/components/combobox";
import { type ComponentProps, useId, useState } from "react";

const TIME_ZONE_ITEMS = SUPPORTED_TIME_ZONES.map((value) => ({ value, label: value }));

type TimeZoneComboboxProps = Pick<
  ComponentProps<typeof ComboboxInput>,
  | "id"
  | "aria-invalid"
  | "aria-labelledby"
  | "aria-describedby"
  | "disabled"
  | "placeholder"
  | "className"
> & {
  value: string | null;
  onValueChange: (value: string) => void;
};

export function TimeZoneCombobox({
  id,
  value,
  onValueChange,
  disabled,
  ...inputProps
}: TimeZoneComboboxProps) {
  const [query, setQuery] = useState<string | null>(null);
  const anchorId = useId();
  const items =
    value && !SUPPORTED_TIME_ZONES.includes(value)
      ? [...TIME_ZONE_ITEMS, { value, label: value }]
      : TIME_ZONE_ITEMS;

  return (
    <Combobox<string>
      allowCustomValue
      disabled={disabled}
      items={items}
      value={value}
      query={query ?? value ?? ""}
      onQueryChange={(next, { reason }) => {
        setQuery(reason === "input-change" ? next : null);
      }}
      onOpenChange={(open) => {
        if (!open) setQuery(null);
      }}
      onValueChange={(next, details) => {
        const candidate = next?.trim();
        if (!isTimeZone(candidate)) {
          details.cancel();
          return;
        }
        onValueChange(candidate);
      }}
    >
      <div id={anchorId}>
        <ComboboxInput {...inputProps} id={id} disabled={disabled} />
      </div>
      <ComboboxContent anchor={`[id="${anchorId}"] > [data-slot="input-group"]`}>
        <ComboboxList>
          {(item: { value: string; label: string }) => (
            <ComboboxItem key={item.value} value={item.value}>
              {item.label}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
