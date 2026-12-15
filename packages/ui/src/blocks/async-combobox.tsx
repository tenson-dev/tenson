"use client";

import { Loading03Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useAsyncOptions } from "@ui-sdk/react/async-options";
import { cn } from "cn";
import { useMemo, useState } from "react";

import { Button } from "../components/button";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "../components/combobox";
import { type UiLabelProps, useUiLabels } from "../lib/labels";

export interface AsyncComboboxOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface AsyncComboboxLoadContext {
  readonly signal: AbortSignal;
  readonly page: number;
}

export type AsyncComboboxLoadResult<T extends string = string> =
  | readonly AsyncComboboxOption<T>[]
  | {
      readonly items: readonly AsyncComboboxOption<T>[];
      readonly hasMore?: boolean;
    };

interface AsyncComboboxBaseProps<T extends string> extends UiLabelProps<"asyncCombobox"> {
  loadOptions: (
    query: string,
    context: AsyncComboboxLoadContext,
  ) => Promise<AsyncComboboxLoadResult<T>>;
  initialOptions?: readonly AsyncComboboxOption<T>[];
  debounceMs?: number;
  minLength?: number;
  immediate?: boolean;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  showClear?: boolean;
  className?: string;
  id?: string;
  name?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  onBlur?: () => void;
}

export interface SingleAsyncComboboxProps<
  T extends string = string,
> extends AsyncComboboxBaseProps<T> {
  multiple?: false;
  value?: T | null;
  defaultValue?: T | null;
  onValueChange?: (value: T | null, option: AsyncComboboxOption<T> | null) => void;
}

export interface MultiAsyncComboboxProps<
  T extends string = string,
> extends AsyncComboboxBaseProps<T> {
  multiple: true;
  value?: T[];
  defaultValue?: T[];
  onValueChange?: (value: T[], options: AsyncComboboxOption<T>[]) => void;
}

export type AsyncComboboxProps<T extends string = string> =
  | SingleAsyncComboboxProps<T>
  | MultiAsyncComboboxProps<T>;

export function AsyncCombobox<T extends string = string>(props: AsyncComboboxProps<T>) {
  const {
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    className,
    debounceMs = 250,
    disabled = false,
    id,
    immediate = false,
    initialOptions = [],
    labels,
    loadOptions,
    locale,
    minLength = 0,
    name,
    onBlur,
    placeholder,
    required,
    showClear = true,
  } = props;
  const text = useUiLabels("asyncCombobox", { locale, labels });
  const anchor = useComboboxAnchor();
  const [internalMultiValue, setInternalMultiValue] = useState<T[]>(() =>
    props.multiple ? (props.defaultValue ?? []) : [],
  );
  const [knownOptions, setKnownOptions] = useState<Map<T, AsyncComboboxOption<T>>>(
    () => new Map(initialOptions.map((item) => [item.value, item])),
  );

  const asyncState = useAsyncOptions<AsyncComboboxOption<T>>(
    async (query, { page, signal }) => {
      const result = await loadOptions(query, { page, signal });
      const isPageResult = !Array.isArray(result) && "items" in result;
      const items = isPageResult
        ? [...(result as { readonly items: readonly AsyncComboboxOption<T>[] }).items]
        : [...(result as readonly AsyncComboboxOption<T>[])];
      const hasMore = isPageResult
        ? Boolean((result as { readonly hasMore?: boolean }).hasMore)
        : false;
      setKnownOptions((prev) => {
        const next = new Map(prev);
        for (const item of items) {
          next.set(item.value, item);
        }
        return next;
      });
      return { items, hasMore };
    },
    { debounce: debounceMs, immediate, minLength },
  );

  const mergedKnown = useMemo(() => {
    const map = new Map<T, AsyncComboboxOption<T>>(knownOptions);
    for (const item of initialOptions) {
      if (!map.has(item.value)) map.set(item.value, item);
    }
    for (const item of asyncState.items) {
      map.set(item.value, item);
    }
    return map;
  }, [asyncState.items, initialOptions, knownOptions]);

  const comboboxItems = useMemo(
    () =>
      asyncState.items.map((item) => ({
        value: item.value,
        label: item.label,
        disabled: item.disabled,
      })),
    [asyncState.items],
  );
  const labelForValue = (val: T) => mergedKnown.get(val)?.label ?? val;

  const handleOpenChange = (open: boolean) => {
    if (open && asyncState.items.length === 0 && asyncState.status === "idle") {
      asyncState.reload();
    }
    if (!open) {
      onBlur?.();
    }
  };

  const renderFooter = () => (
    <>
      {asyncState.status === "loading" ? (
        <output
          className="flex items-center justify-center gap-1.5 border-t border-border/60 px-3 py-2 text-xs text-muted-foreground"
          data-slot="async-combobox-loading"
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-3.5 animate-spin motion-reduce:animate-none"
            icon={Loading03Icon}
          />
          <span>{text.loading}</span>
        </output>
      ) : null}

      {asyncState.status === "error" ? (
        <div
          className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2 text-xs text-destructive"
          data-slot="async-combobox-error"
          role="alert"
        >
          <span>{text.error}</span>
          <Button onClick={() => asyncState.reload()} size="xs" type="button" variant="ghost">
            <HugeiconsIcon aria-hidden="true" className="size-3" icon={RefreshIcon} />
            {text.retry}
          </Button>
        </div>
      ) : null}

      {asyncState.status !== "loading" && asyncState.hasMore ? (
        <div className="border-t border-border/60 p-1">
          <Button
            className="w-full justify-center text-xs"
            data-slot="async-combobox-load-more"
            onClick={() => asyncState.loadMore()}
            size="xs"
            type="button"
            variant="ghost"
          >
            {text.loadMore}
          </Button>
        </div>
      ) : null}
    </>
  );

  if (props.multiple) {
    const selectedValues = props.value ?? internalMultiValue;
    return (
      <Combobox<T, true>
        defaultValue={props.defaultValue}
        disabled={disabled}
        filter={false}
        itemToLabel={labelForValue}
        items={comboboxItems}
        locale={locale}
        multiple
        name={name}
        onLoadMore={asyncState.hasMore ? asyncState.loadMore : undefined}
        onOpenChange={handleOpenChange}
        onQueryChange={asyncState.setQuery}
        onValueChange={(next) => {
          const list = Array.isArray(next) ? next : [];
          if (props.value === undefined) {
            setInternalMultiValue(list);
          }
          props.onValueChange?.(
            list,
            list.map((val) => mergedKnown.get(val) ?? { value: val, label: val }),
          );
        }}
        status={asyncState.status}
        value={props.value}
      >
        <ComboboxChips className={cn("w-full", className)} ref={anchor}>
          {selectedValues.map((val) => (
            <ComboboxChip key={val} locale={locale} value={val}>
              {labelForValue(val)}
            </ComboboxChip>
          ))}
          <ComboboxChipsInput
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            disabled={disabled}
            id={id}
            placeholder={selectedValues.length === 0 ? (placeholder ?? text.searchPlaceholder) : ""}
            required={required && selectedValues.length === 0}
          />
        </ComboboxChips>
        <ComboboxContent anchor={anchor}>
          <ComboboxList>
            {asyncState.items.map((option) => (
              <ComboboxItem
                disabled={option.disabled}
                key={option.value}
                label={option.label}
                value={option.value}
              >
                <div className="min-w-0 flex-1 text-start">
                  <div className="truncate">{option.label}</div>
                  {option.description ? (
                    <div className="truncate text-xs font-normal text-muted-foreground">
                      {option.description}
                    </div>
                  ) : null}
                </div>
              </ComboboxItem>
            ))}
          </ComboboxList>
          {asyncState.status === "idle" ? <ComboboxEmpty>{text.empty}</ComboboxEmpty> : null}
          {renderFooter()}
        </ComboboxContent>
      </Combobox>
    );
  }

  return (
    <Combobox<T, false>
      defaultValue={props.defaultValue}
      disabled={disabled}
      filter={false}
      itemToLabel={labelForValue}
      items={comboboxItems}
      locale={locale}
      name={name}
      onLoadMore={asyncState.hasMore ? asyncState.loadMore : undefined}
      onOpenChange={handleOpenChange}
      onQueryChange={asyncState.setQuery}
      onValueChange={(next) => {
        const value = (next ?? null) as T | null;
        props.onValueChange?.(value, value === null ? null : (mergedKnown.get(value) ?? null));
      }}
      status={asyncState.status}
      value={props.value}
    >
      <ComboboxInput
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn("w-full", className)}
        disabled={disabled}
        id={id}
        locale={locale}
        placeholder={placeholder ?? text.searchPlaceholder}
        required={required}
        showClear={showClear}
      />
      <ComboboxContent>
        <ComboboxList>
          {asyncState.items.map((option) => (
            <ComboboxItem
              disabled={option.disabled}
              key={option.value}
              label={option.label}
              value={option.value}
            >
              <div className="min-w-0 flex-1 text-start">
                <div className="truncate">{option.label}</div>
                {option.description ? (
                  <div className="truncate text-xs font-normal text-muted-foreground">
                    {option.description}
                  </div>
                ) : null}
              </div>
            </ComboboxItem>
          ))}
        </ComboboxList>
        {asyncState.status === "idle" ? <ComboboxEmpty>{text.empty}</ComboboxEmpty> : null}
        {renderFooter()}
      </ComboboxContent>
    </Combobox>
  );
}
AsyncCombobox.displayName = "AsyncCombobox";
