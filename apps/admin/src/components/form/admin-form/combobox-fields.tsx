import {
  AsyncCombobox as UiAsyncCombobox,
  type AsyncComboboxOption,
  type AsyncComboboxProps,
} from "@tenson/ui/blocks/async-combobox";
import {
  CascadeSelect as UiCascadeSelect,
  CascadeSelectContent,
  CascadeSelectInput,
  CascadeSelectItems,
  CascadeSelectList,
  CascadeSelectNav,
  CascadeSelectTrigger,
  CascadeSelectValue,
  type CascadeSelectNode,
} from "@tenson/ui/blocks/cascade-select";
import { DeptTreeSelect, type DeptTreeSelectProps } from "@tenson/ui/blocks/dept-tree-select";
import {
  Combobox as UiCombobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxSeparator,
} from "@tenson/ui/components/combobox";
import { cn } from "@tenson/ui/lib/utils";
import type { ReactNode } from "react";
import { useLocale } from "use-intl";

import { useFieldContext } from "./context";
import { type FieldPresentation, Control } from "./control";

export function Department({
  nodes,
  disabledIds,
  allowClear,
  searchable,
  className,
  ...presentation
}: FieldPresentation &
  Pick<DeptTreeSelectProps, "nodes" | "disabledIds" | "searchable" | "className"> & {
    allowClear?: boolean;
  }) {
  const field = useFieldContext<number | null>();
  return (
    <Control {...presentation} group>
      {(attrs) => (
        <DeptTreeSelect
          {...attrs}
          allowClear={allowClear}
          className={className}
          disabledIds={disabledIds}
          mode="single"
          nodes={nodes}
          onChange={field.handleChange}
          searchable={searchable}
          value={field.state.value}
        />
      )}
    </Control>
  );
}

export function ComboboxField<T extends string>({
  items,
  disabled,
  placeholder,
  showClear = true,
  emptyMessage,
  className,
  contentClassName,
  ...presentation
}: FieldPresentation & {
  items: readonly {
    value: T;
    label: string;
    disabled?: boolean;
    group?: string;
    content?: ReactNode;
  }[];
  disabled?: boolean;
  placeholder?: string;
  showClear?: boolean;
  emptyMessage?: string;
  className?: string;
  contentClassName?: string;
}) {
  const field = useFieldContext<T | null>();
  const locale = useLocale();
  const contentByValue = new Map(items.map((item) => [item.value, item.content]));
  const hasGroups = items.some((item) => item.group !== undefined);
  type DataItem = { value: T; label: string; disabled?: boolean };
  type DataGroup = { type: "group"; label: string; items: DataItem[] };
  type DataEntry = DataItem | DataGroup;
  const comboboxItems: DataEntry[] = hasGroups
    ? Array.from(Map.groupBy(items, (item) => item.group ?? "")).flatMap<DataEntry>(
        ([group, groupItems]): DataEntry[] => {
          const mapped: DataItem[] = groupItems.map(({ value, label, disabled: itemDisabled }) => ({
            value,
            label,
            disabled: itemDisabled,
          }));
          return group ? [{ type: "group" as const, label: group, items: mapped }] : mapped;
        },
      )
    : items.map(({ value, label, disabled: itemDisabled }) => ({
        value,
        label,
        disabled: itemDisabled,
      }));
  const renderItem = (item: DataItem) => (
    <ComboboxItem disabled={item.disabled} key={item.value} label={item.label} value={item.value}>
      {contentByValue.get(item.value) ?? item.label}
    </ComboboxItem>
  );
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiCombobox<T, false>
          disabled={disabled}
          items={comboboxItems}
          locale={locale}
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) => field.handleChange(next ?? null)}
          value={field.state.value ?? null}
        >
          <ComboboxInput
            {...attrs}
            className={cn("w-full", className)}
            disabled={disabled}
            locale={locale}
            placeholder={placeholder}
            required={presentation.required}
            showClear={showClear}
          />
          <ComboboxContent className={contentClassName}>
            <ComboboxList>
              {(entry: DataEntry, index: number) =>
                "type" in entry ? (
                  <ComboboxGroup key={entry.label}>
                    {index > 0 && <ComboboxSeparator />}
                    <ComboboxLabel className="py-1.5 font-medium">{entry.label}</ComboboxLabel>
                    {entry.items.map(renderItem)}
                  </ComboboxGroup>
                ) : (
                  renderItem(entry)
                )
              }
            </ComboboxList>
            <ComboboxEmpty>{emptyMessage}</ComboboxEmpty>
          </ComboboxContent>
        </UiCombobox>
      )}
    </Control>
  );
}

export function AsyncComboboxField<T extends string>({
  loadOptions,
  initialOptions,
  debounceMs,
  minLength,
  immediate,
  placeholder,
  disabled,
  showClear = true,
  className,
  ...presentation
}: FieldPresentation & {
  loadOptions: AsyncComboboxProps<T>["loadOptions"];
  initialOptions?: readonly AsyncComboboxOption<T>[];
  debounceMs?: number;
  minLength?: number;
  immediate?: boolean;
  placeholder?: string;
  disabled?: boolean;
  showClear?: boolean;
  className?: string;
}) {
  const field = useFieldContext<T | null>();
  const locale = useLocale();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiAsyncCombobox<T>
          {...attrs}
          className={className}
          debounceMs={debounceMs}
          disabled={disabled}
          immediate={immediate}
          initialOptions={initialOptions}
          loadOptions={loadOptions}
          locale={locale}
          minLength={minLength}
          name={field.name}
          onBlur={field.handleBlur}
          onValueChange={(next) => field.handleChange(next)}
          placeholder={placeholder}
          required={presentation.required}
          showClear={showClear}
          value={field.state.value ?? null}
        />
      )}
    </Control>
  );
}

export function CascadeSelectField({
  items,
  disabled,
  placeholder,
  searchable = true,
  selectable = "leaf",
  className,
  ...presentation
}: FieldPresentation & {
  items: CascadeSelectNode[];
  disabled?: boolean;
  placeholder?: string;
  searchable?: boolean;
  selectable?: "leaf" | "any";
  className?: string;
}) {
  const field = useFieldContext<string | null>();
  return (
    <Control {...presentation}>
      {(attrs) => (
        <UiCascadeSelect
          disabled={disabled}
          items={items}
          name={field.name}
          onOpenChange={(open) => {
            if (!open) field.handleBlur();
          }}
          onValueChange={(next) =>
            field.handleChange(typeof next === "string" && next ? next : null)
          }
          selectable={selectable}
          value={field.state.value ?? ""}
        >
          <CascadeSelectTrigger
            {...attrs}
            aria-required={presentation.required}
            className={cn("w-full", className)}
          >
            <CascadeSelectValue placeholder={placeholder} />
          </CascadeSelectTrigger>
          <CascadeSelectContent>
            {searchable ? (
              <CascadeSelectNav>
                <CascadeSelectInput />
              </CascadeSelectNav>
            ) : null}
            <CascadeSelectList>
              <CascadeSelectItems />
            </CascadeSelectList>
          </CascadeSelectContent>
        </UiCascadeSelect>
      )}
    </Control>
  );
}
