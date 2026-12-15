"use client";

import {
  ArrowLeft01Icon,
  ArrowLeftDoubleIcon,
  ArrowRight01Icon,
  ArrowRightDoubleIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { useId, useMemo, useState } from "react";

import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../components/input-group";
import { ScrollArea } from "../components/scroll-area";
import { type UiLabelProps, useUiLabels } from "../lib/labels";
import { useUiLocale } from "../lib/locale";

export interface TransferItem<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface TransferProps<T extends string = string> extends UiLabelProps<"transfer"> {
  items: readonly TransferItem<T>[];
  value?: readonly T[];
  defaultValue?: readonly T[];
  onValueChange?: (next: T[]) => void;
  sourceTitle?: string;
  targetTitle?: string;
  searchable?: boolean;
  disabled?: boolean;
  className?: string;
}

export function Transfer<T extends string = string>({
  className,
  defaultValue = [],
  disabled = false,
  items,
  labels,
  locale,
  onValueChange,
  searchable = true,
  sourceTitle,
  targetTitle,
  value: controlledValue,
}: TransferProps<T>) {
  const currentLocale = useUiLocale(locale);
  const text = useUiLabels("transfer", { locale: currentLocale, labels });
  const numberFormat = new Intl.NumberFormat(currentLocale);
  const instanceId = useId();
  const [uncontrolledValue, setUncontrolledValue] = useState<T[]>(() => [...defaultValue]);
  const targetValues = controlledValue ?? uncontrolledValue;
  const targetSet = useMemo(() => new Set<T>(targetValues), [targetValues]);

  const [sourceChecked, setSourceChecked] = useState<Set<T>>(() => new Set());
  const [targetChecked, setTargetChecked] = useState<Set<T>>(() => new Set());
  const [sourceQuery, setSourceQuery] = useState("");
  const [targetQuery, setTargetQuery] = useState("");

  const sourceItems = useMemo(
    () => items.filter((item) => !targetSet.has(item.value)),
    [items, targetSet],
  );
  const targetItems = useMemo(
    () => items.filter((item) => targetSet.has(item.value)),
    [items, targetSet],
  );

  const filterList = (list: readonly TransferItem<T>[], query: string) => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return list;
    return list.filter(
      (item) =>
        item.label.toLowerCase().includes(normalized) ||
        item.description?.toLowerCase().includes(normalized),
    );
  };

  const visibleSource = useMemo(
    () => filterList(sourceItems, sourceQuery),
    [sourceItems, sourceQuery],
  );
  const visibleTarget = useMemo(
    () => filterList(targetItems, targetQuery),
    [targetItems, targetQuery],
  );

  const commitTarget = (next: T[]) => {
    if (controlledValue === undefined) setUncontrolledValue(next);
    onValueChange?.(next);
  };

  const moveToTarget = (values: readonly T[]) => {
    if (disabled || values.length === 0) return;
    const moving = new Set(values);
    const next = [...targetValues, ...values.filter((val) => !targetSet.has(val))];
    setSourceChecked((prev) => new Set([...prev].filter((val) => !moving.has(val))));
    commitTarget(next);
  };

  const moveToSource = (values: readonly T[]) => {
    if (disabled || values.length === 0) return;
    const removing = new Set(values);
    const next = targetValues.filter((val) => !removing.has(val));
    setTargetChecked((prev) => new Set([...prev].filter((val) => !removing.has(val))));
    commitTarget(next);
  };

  const selectedSourceMovable = visibleSource
    .filter((item) => !item.disabled && sourceChecked.has(item.value))
    .map((item) => item.value);
  const selectedTargetMovable = visibleTarget
    .filter((item) => !item.disabled && targetChecked.has(item.value))
    .map((item) => item.value);
  const allSourceMovable = visibleSource.filter((item) => !item.disabled).map((item) => item.value);
  const allTargetMovable = visibleTarget.filter((item) => !item.disabled).map((item) => item.value);

  const renderPane = (pane: {
    side: "source" | "target";
    title: string;
    allItems: readonly TransferItem<T>[];
    visibleItems: readonly TransferItem<T>[];
    checkedSet: ReadonlySet<T>;
    setCheckedSet: React.Dispatch<React.SetStateAction<Set<T>>>;
    query: string;
    setQuery: (next: string) => void;
  }) => {
    const enabledVisible = pane.visibleItems.filter((item) => !item.disabled);
    const checkedCount = enabledVisible.filter((item) => pane.checkedSet.has(item.value)).length;
    const allChecked = enabledVisible.length > 0 && checkedCount === enabledVisible.length;
    const someChecked = checkedCount > 0 && !allChecked;
    const selectAllId = `${instanceId}-${pane.side}-select-all`;

    const toggleAll = (nextChecked: boolean | "indeterminate") => {
      const checked = nextChecked === true;
      pane.setCheckedSet((prev) => {
        const next = new Set(prev);
        for (const item of enabledVisible) {
          if (checked) next.add(item.value);
          else next.delete(item.value);
        }
        return next;
      });
    };

    const toggleOne = (itemValue: T, nextChecked: boolean | "indeterminate") => {
      const checked = nextChecked === true;
      pane.setCheckedSet((prev) => {
        const next = new Set(prev);
        if (checked) next.add(itemValue);
        else next.delete(itemValue);
        return next;
      });
    };

    return (
      <section
        aria-label={pane.title}
        className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background"
        data-slot={`transfer-${pane.side}`}
      >
        <header className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
          <label
            className="flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground"
            htmlFor={selectAllId}
          >
            <Checkbox
              aria-label={`${text.selectAll} (${pane.title})`}
              checked={allChecked ? true : someChecked ? "indeterminate" : false}
              disabled={disabled || enabledVisible.length === 0}
              id={selectAllId}
              onCheckedChange={toggleAll}
            />
            <span>{pane.title}</span>
          </label>
          <span className="text-xs text-muted-foreground tabular-nums">
            {text.selectedSummary(
              numberFormat.format(checkedCount),
              numberFormat.format(pane.allItems.length),
            )}
          </span>
        </header>

        {searchable ? (
          <div className="border-b border-border p-2">
            <InputGroup className="h-8 w-full">
              <InputGroupAddon>
                <HugeiconsIcon aria-hidden="true" className="size-3.5" icon={Search01Icon} />
              </InputGroupAddon>
              <InputGroupInput
                aria-label={`${text.searchPlaceholder} (${pane.title})`}
                className="h-full text-xs"
                disabled={disabled}
                onValueChange={pane.setQuery}
                placeholder={text.searchPlaceholder}
                value={pane.query}
              />
            </InputGroup>
          </div>
        ) : null}

        <ScrollArea className="h-56">
          {pane.visibleItems.length > 0 ? (
            <ul className="space-y-0.5 p-1.5">
              {pane.visibleItems.map((item) => {
                const itemId = `${instanceId}-${pane.side}-${item.value}`;
                const itemDisabled = disabled || Boolean(item.disabled);
                return (
                  <li key={item.value}>
                    <label
                      className={cn(
                        "flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors",
                        itemDisabled
                          ? "cursor-not-allowed opacity-50"
                          : "cursor-pointer hover:bg-muted",
                      )}
                      htmlFor={itemId}
                    >
                      <Checkbox
                        checked={pane.checkedSet.has(item.value)}
                        disabled={itemDisabled}
                        id={itemId}
                        onCheckedChange={(checked) => toggleOne(item.value, checked)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.label}</span>
                        {item.description ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {item.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex h-full items-center justify-center px-3 py-8 text-xs text-muted-foreground">
              {text.empty}
            </div>
          )}
        </ScrollArea>
      </section>
    );
  };

  return (
    <div
      className={cn("flex flex-col items-stretch gap-3 sm:flex-row sm:items-center", className)}
      data-slot="transfer"
    >
      {renderPane({
        allItems: sourceItems,
        checkedSet: sourceChecked,
        query: sourceQuery,
        setCheckedSet: setSourceChecked,
        setQuery: setSourceQuery,
        side: "source",
        title: sourceTitle ?? text.sourceTitle,
        visibleItems: visibleSource,
      })}

      <div
        className="flex flex-row items-center justify-center gap-1.5 sm:flex-col"
        data-slot="transfer-actions"
      >
        <Button
          aria-label={text.moveToTarget}
          disabled={disabled || selectedSourceMovable.length === 0}
          onClick={() => moveToTarget(selectedSourceMovable)}
          size="icon-sm"
          type="button"
          variant="outline"
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4 rtl:rotate-180"
            icon={ArrowRight01Icon}
            strokeWidth={2}
          />
        </Button>
        <Button
          aria-label={text.moveToSource}
          disabled={disabled || selectedTargetMovable.length === 0}
          onClick={() => moveToSource(selectedTargetMovable)}
          size="icon-sm"
          type="button"
          variant="outline"
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4 rtl:rotate-180"
            icon={ArrowLeft01Icon}
            strokeWidth={2}
          />
        </Button>
        <Button
          aria-label={text.moveAllToTarget}
          disabled={disabled || allSourceMovable.length === 0}
          onClick={() => moveToTarget(allSourceMovable)}
          size="icon-sm"
          type="button"
          variant="outline"
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4 rtl:rotate-180"
            icon={ArrowRightDoubleIcon}
            strokeWidth={2}
          />
        </Button>
        <Button
          aria-label={text.moveAllToSource}
          disabled={disabled || allTargetMovable.length === 0}
          onClick={() => moveToSource(allTargetMovable)}
          size="icon-sm"
          type="button"
          variant="outline"
        >
          <HugeiconsIcon
            aria-hidden="true"
            className="size-4 rtl:rotate-180"
            icon={ArrowLeftDoubleIcon}
            strokeWidth={2}
          />
        </Button>
      </div>

      {renderPane({
        allItems: targetItems,
        checkedSet: targetChecked,
        query: targetQuery,
        setCheckedSet: setTargetChecked,
        setQuery: setTargetQuery,
        side: "target",
        title: targetTitle ?? text.targetTitle,
        visibleItems: visibleTarget,
      })}
    </div>
  );
}
Transfer.displayName = "Transfer";
