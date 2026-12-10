"use client";

import {
  Cancel01Icon,
  Columns3CogIcon,
  FilterIcon,
  ReloadIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { RowData } from "@tanstack/react-table";
import { cn } from "cn";
import { useEffect, useId, useRef, useState } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

import { Button } from "../../components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import { FieldTitle } from "../../components/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "../../components/input-group";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../../components/popover";
import { ScrollArea } from "../../components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "../../components/segmented-control";
import { uiLanguage, useUiLocale } from "../../lib/locale";
import { reconcileDataTableColumnOrder } from "./column-order";
import { useDataTable } from "./context";
import { isDataTableToolColumn, type DataTableRow } from "./features";
import { DATA_TABLE_LABELS, type DataTableLabels, type DataTableLocale } from "./labels";
import { clampColumnSize } from "./pinning";
import type { DataTableDensity } from "./types";
import { DataTableViewColumnList } from "./view-column-list";

const DEFAULT_SEARCH_DEBOUNCE_MS = 150;
const SEARCH_HEIGHT_CLASSES = { sm: "h-8", md: "h-9", lg: "h-10" } as const;

export type DataTableToolbarProps = ComponentPropsWithoutRef<"div">;

export const DataTableToolbar = ({ className, ...props }: DataTableToolbarProps) => (
  <div
    className={cn("flex flex-wrap items-center justify-between gap-2.5", className)}
    data-slot="data-table-toolbar"
    {...props}
  />
);
DataTableToolbar.displayName = "DataTableToolbar";

export interface DataTableSearchInputProps {
  value: string;
  onValueChange: (value: string) => void;
  /** Locale for standalone search controls. Defaults to the page locale. */
  locale?: DataTableLocale;
  labels?: Partial<Pick<DataTableLabels, "searchLabel" | "searchPlaceholder" | "clearSearch">>;
  /**
   * Placeholder text shown when empty.
   */
  placeholder?: string;
  /**
   * Debounce duration in milliseconds before applying the search value. Set to `0` for synchronous updates.
   * @default 150
   */
  debounceMs?: number;
  /**
   * Visual size of the search input.
   * @default "sm"
   */
  size?: "sm" | "md" | "lg";
  /**
   * Accessible label for the search input.
   */
  "aria-label"?: string;
  /**
   * Custom class name for the outer `InputGroup`.
   */
  className?: string;
}

export interface SearchDraftState {
  base: string;
  value: string;
  emitted: string | null;
  externalResets: number;
}

/**
 * Reconciles controlled search input state when `externalValue` changes:
 * - If `externalValue` matches our own last debounced emission, treat it as an async URL/query
 *   echo and preserve any newer in-flight keystrokes without cancelling the active timer.
 * - Otherwise treat it as a genuine external change (reset button, back/forward navigation) and
 *   overwrite the draft while incrementing `externalResets` so the pending timer is cancelled.
 */
export function reconcileSearchDraft(
  state: SearchDraftState,
  externalValue: string,
): SearchDraftState {
  if (state.base === externalValue) {
    return state;
  }
  if (state.emitted === externalValue) {
    return {
      base: externalValue,
      value: state.value,
      emitted: null,
      externalResets: state.externalResets,
    };
  }
  return {
    base: externalValue,
    value: externalValue,
    emitted: null,
    externalResets: state.externalResets + 1,
  };
}

export const DataTableSearchInput = ({
  "aria-label": ariaLabel,
  className,
  debounceMs = DEFAULT_SEARCH_DEBOUNCE_MS,
  locale,
  labels: labelOverrides,
  onValueChange,
  placeholder,
  size = "sm",
  value: externalValue,
}: DataTableSearchInputProps) => {
  const language = uiLanguage(useUiLocale(locale));
  const labels = { ...DATA_TABLE_LABELS[language], ...labelOverrides };
  const [draft, setDraft] = useState<SearchDraftState>(() => ({
    base: externalValue,
    value: externalValue,
    emitted: null,
    externalResets: 0,
  }));
  const syncedDraft = reconcileSearchDraft(draft, externalValue);
  if (syncedDraft !== draft) {
    setDraft(syncedDraft);
  }

  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const value = syncedDraft.value;

  // Cancel pending debounced emissions only on genuine external resets (not on self-emitted echoes).
  useEffect(() => {
    if (syncedDraft.externalResets > 0 && timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [syncedDraft.externalResets]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );

  const handleValueChange = (nextValue: string, immediate = false) => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (debounceMs <= 0 || immediate) {
      setDraft((prev) => ({
        ...prev,
        base: externalValue,
        value: nextValue,
        emitted: nextValue,
      }));
      onValueChange(nextValue);
      return;
    }

    setDraft((prev) => ({
      ...prev,
      base: externalValue,
      value: nextValue,
    }));

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setDraft((prev) => ({ ...prev, emitted: nextValue }));
      onValueChange(nextValue);
    }, debounceMs);
  };

  return (
    <InputGroup
      className={cn("w-full max-w-64", SEARCH_HEIGHT_CLASSES[size], className)}
      data-slot="data-table-search"
    >
      <InputGroupAddon>
        <HugeiconsIcon aria-hidden icon={Search01Icon} strokeWidth={2} className="size-3.5" />
      </InputGroupAddon>
      <InputGroupInput
        aria-label={ariaLabel ?? labels.searchLabel}
        className="h-full"
        onValueChange={(nextValue) => handleValueChange(nextValue)}
        placeholder={placeholder ?? labels.searchPlaceholder}
        ref={inputRef}
        value={value}
      />
      {value ? (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label={labels.clearSearch}
            onClick={() => {
              handleValueChange("", true);
              inputRef.current?.focus();
            }}
            size="icon-xs"
          >
            <HugeiconsIcon aria-hidden icon={Cancel01Icon} strokeWidth={2} />
          </InputGroupButton>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
};
DataTableSearchInput.displayName = "DataTableSearchInput";

export interface DataTableSearchProps extends Omit<
  DataTableSearchInputProps,
  "value" | "onValueChange" | "labels" | "locale"
> {
  /** When omitted, the input binds to the table's global filter. */
  columnId?: string;
}

export const DataTableSearch = ({ columnId, ...props }: DataTableSearchProps) => {
  const { labels, table } = useDataTable();
  const targetColumn = columnId ? table.getColumn(columnId) : undefined;
  const filterValue = columnId ? targetColumn?.getFilterValue() : table.state.globalFilter;

  const applyFilter = (nextValue: string) => {
    if (columnId) {
      targetColumn?.setFilterValue(nextValue || undefined);
    } else {
      table.setGlobalFilter(nextValue);
    }
  };

  return (
    <DataTableSearchInput
      {...props}
      labels={labels}
      onValueChange={applyFilter}
      value={typeof filterValue === "string" ? filterValue : ""}
    />
  );
};
DataTableSearch.displayName = "DataTableSearch";

export interface DataTableFacetedFilterOption {
  label: string;
  value: string;
  icon?: ReactNode;
}

export interface DataTableFacetedFilterProps {
  /**
   * Column ID to filter (recommended to pair with `filterFn: "inArray"` on the column definition).
   */
  columnId: string;
  /**
   * Use single selection when the server accepts one value for this column.
   * @default "multiple"
   */
  selectionMode?: "single" | "multiple";
  disabled?: boolean;
  /**
   * Button label displayed on the filter trigger.
   */
  title: string;
  /**
   * Selectable facet options.
   */
  options: readonly DataTableFacetedFilterOption[];
  /**
   * Shows matching row counts next to each option when faceted unique values are available.
   * @default true
   */
  showCounts?: boolean;
  /**
   * Custom class name for the trigger button.
   */
  className?: string;
}

export const DataTableFacetedFilter = ({
  className,
  columnId,
  disabled,
  options,
  selectionMode = "multiple",
  showCounts = true,
  title,
}: DataTableFacetedFilterProps) => {
  const { labels, table } = useDataTable();
  const column = table.getColumn(columnId);

  if (!column) {
    return null;
  }

  const facets = showCounts ? column.getFacetedUniqueValues() : undefined;
  const rawFilterValue = column.getFilterValue();
  const singleSelection = selectionMode === "single";
  const selectedValue = typeof rawFilterValue === "string" ? rawFilterValue : undefined;
  const selectedValues = new Set<string>(
    Array.isArray(rawFilterValue) ? rawFilterValue.map(String) : [],
  );
  const selectedLabel = singleSelection
    ? (options.find((option) => option.value === selectedValue)?.label ?? selectedValue)
    : selectedValues.size || undefined;

  const toggleOption = (optionValue: string, checked: boolean) => {
    const next = new Set(selectedValues);
    if (checked) {
      next.add(optionValue);
    } else {
      next.delete(optionValue);
    }
    const nextArray = [...next];
    column.setFilterValue(nextArray.length > 0 ? nextArray : undefined);
  };

  const items = options.map((option) => {
    const count = facets?.get(option.value);
    const label = (
      <>
        {option.icon}
        <span className="flex-1 truncate">{option.label}</span>
        {count !== undefined ? (
          <span className="ml-auto pl-2 text-xs text-muted-foreground tabular-nums">{count}</span>
        ) : null}
      </>
    );

    if (singleSelection) {
      return (
        <DropdownMenuRadioItem closeOnSelect key={option.value} value={option.value}>
          {label}
        </DropdownMenuRadioItem>
      );
    }

    return (
      <DropdownMenuCheckboxItem
        checked={selectedValues.has(option.value)}
        closeOnSelect={false}
        key={option.value}
        onCheckedChange={(checked) => toggleOption(option.value, checked)}
        value={option.value}
      >
        {label}
      </DropdownMenuCheckboxItem>
    );
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            className={cn("border-dashed", className)}
            data-slot="data-table-faceted-filter"
            disabled={disabled}
            size="sm"
            variant="outline"
          />
        }
      >
        <HugeiconsIcon
          aria-hidden
          icon={FilterIcon}
          strokeWidth={2}
          className="size-3.5 text-muted-foreground"
        />
        <span>{title}</span>
        {selectedLabel ? (
          <span className="ml-0.5 rounded-sm bg-secondary px-1.5 py-0.5 text-[11px] leading-none font-medium text-secondary-foreground tabular-nums">
            {selectedLabel}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{title}</DropdownMenuLabel>
          {singleSelection ? (
            <DropdownMenuRadioGroup
              onValueChange={(value) => column.setFilterValue(value)}
              value={selectedValue ?? ""}
            >
              {items}
            </DropdownMenuRadioGroup>
          ) : (
            items
          )}
        </DropdownMenuGroup>
        {selectedLabel ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                column.setFilterValue(undefined);
              }}
            >
              <HugeiconsIcon aria-hidden icon={ReloadIcon} strokeWidth={2} />

              {labels.clearFilters}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
DataTableFacetedFilter.displayName = "DataTableFacetedFilter";

export interface DataTableViewOptionsProps {
  /**
   * Optional custom trigger button label.
   */
  label?: string;
  /**
   * Shows the action to restore the default table view.
   * @default true
   */
  showReset?: boolean;
  /**
   * Custom class name for the trigger button.
   */
  className?: string;
}

export const DataTableViewOptions = ({
  className,
  label,
  showReset = true,
}: DataTableViewOptionsProps) => {
  const { defaultDensity, density, labels, resetView, setDensity, table } = useDataTable();
  const id = useId();
  const densityLabelId = id + "-density";
  const columnsLabelId = id + "-columns";
  const title = label ?? labels.viewOptions;
  const leafColumns = table.getAllLeafColumns();
  const hideableColumns = leafColumns.filter((column) => column.getCanHide());
  const visibleDataColumnCount = leafColumns.filter(
    (column) => column.getIsVisible() && !isDataTableToolColumn(column.columnDef.meta),
  ).length;
  const { columnPinning, columnVisibility } = table.state;
  const hasCustomVisibility = leafColumns.some(
    (column) =>
      (columnVisibility[column.id] !== false) !==
      (table.initialState.columnVisibility[column.id] !== false),
  );
  const hasCustomPinning = (["start", "end"] as const).some((side) => {
    const pinned = columnPinning[side] ?? [];
    const defaults = table.initialState.columnPinning[side] ?? [];
    return (
      pinned.length !== defaults.length || pinned.some((columnId, i) => columnId !== defaults[i])
    );
  });
  const defaultOrder = reconcileDataTableColumnOrder(
    table
      .getAllFlatColumns()
      .filter((column) => column.columns.length === 0)
      .map(({ id }) => ({ id, movable: true })),
    table.initialState.columnOrder,
  );
  const hasCustomOrder = leafColumns.some((column, index) => column.id !== defaultOrder[index]);
  const initialSizing = table.initialState.columnSizing;
  const hasCustomSizing = leafColumns.some((column) => {
    const defaultSize = Object.hasOwn(initialSizing, column.id)
      ? initialSizing[column.id]
      : undefined;
    return column.getSize() !== clampColumnSize(defaultSize, column.columnDef);
  });
  const isCustomized =
    density !== defaultDensity ||
    hasCustomVisibility ||
    hasCustomPinning ||
    hasCustomOrder ||
    hasCustomSizing;

  const handleColumnOrderChange = (order: string[]) => {
    const movable = new Set(order);
    table.setColumnOrder(
      reconcileDataTableColumnOrder(
        leafColumns.map(({ id }) => ({ id, movable: movable.has(id) })),
        order,
      ),
    );
  };

  return (
    <Popover>
      <PopoverTrigger
        aria-description={isCustomized ? labels.customizedView : undefined}
        data-customized={isCustomized ? "" : undefined}
        render={
          <Button
            className={className}
            data-slot="data-table-view-options"
            size="sm"
            variant="outline"
          />
        }
      >
        <HugeiconsIcon
          aria-hidden
          icon={Columns3CogIcon}
          strokeWidth={2}
          className="size-3.5 text-muted-foreground"
        />
        <span>{title}</span>
        {isCustomized ? <span aria-hidden className="size-1.5 rounded-full bg-primary" /> : null}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-(--available-height) w-80 max-w-[calc(100vw-1.5rem)] gap-3 overflow-hidden p-3"
        sideOffset={6}
      >
        <PopoverTitle className="sr-only">{title}</PopoverTitle>
        <div className="shrink-0 space-y-1.5">
          <FieldTitle id={densityLabelId}>{labels.rowDensity}</FieldTitle>
          <SegmentedControl<DataTableDensity>
            aria-labelledby={densityLabelId}
            fullWidth
            onValueChange={(next) => {
              if (next) setDensity(next);
            }}
            size="sm"
            value={density}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="compact">{labels.densityCompact}</SegmentedControlItem>
            <SegmentedControlItem value="default">{labels.densityDefault}</SegmentedControlItem>
            <SegmentedControlItem value="comfortable">
              {labels.densityComfortable}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
        {hideableColumns.length > 0 ? (
          <div className="flex min-h-0 flex-col gap-1.5">
            <div className="flex shrink-0 items-baseline justify-between gap-2">
              <FieldTitle id={columnsLabelId}>{labels.toggleColumns}</FieldTitle>
              <span className="text-xs text-muted-foreground tabular-nums">
                {labels.visibleColumnsCount(
                  hideableColumns.filter((column) => column.getIsVisible()).length,
                  hideableColumns.length,
                )}
              </span>
            </div>
            <ScrollArea className="max-h-80 min-h-0 rounded-md border border-border/70 [&_[data-slot=scroll-area-viewport]]:overscroll-y-contain">
              <DataTableViewColumnList
                columns={hideableColumns}
                columnsLabelId={columnsLabelId}
                onOrderChange={handleColumnOrderChange}
                visibleDataColumnCount={visibleDataColumnCount}
              />
            </ScrollArea>
          </div>
        ) : null}
        {showReset ? (
          <div className="shrink-0 border-t border-border/70 pt-2">
            <Button
              className="-ms-2 text-muted-foreground"
              onClick={resetView}
              size="sm"
              variant="ghost"
            >
              <HugeiconsIcon
                aria-hidden
                className="size-3.5"
                data-icon="inline-start"
                icon={ReloadIcon}
                strokeWidth={2}
              />
              {labels.resetView}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
};
DataTableViewOptions.displayName = "DataTableViewOptions";

export interface DataTableSelectionBarProps<TData extends RowData = RowData> {
  /**
   * Bulk action controls rendered alongside the selected count. Accepts a ReactNode or a render function receiving the selected rows.
   */
  children?: ReactNode | ((selectedRows: DataTableRow<TData>[]) => ReactNode);
  /**
   * Custom class name for the selection bar container.
   */
  className?: string;
}

export const DataTableSelectionBar = <TData extends RowData = RowData>({
  children,
  className,
}: DataTableSelectionBarProps<TData>) => {
  const { labels, table } = useDataTable<TData>();

  return (
    <table.Subscribe source={table.atoms.rowSelection}>
      {() => {
        const selectedRows = table.getSelectedRowModel().rows;
        if (selectedRows.length === 0) {
          return null;
        }

        const totalRows = table.getFilteredRowModel().rows.length;
        const resolvedChildren = typeof children === "function" ? children(selectedRows) : children;

        return (
          <section
            aria-label={labels.selectedCount(selectedRows.length, totalRows)}
            aria-live="polite"
            className={cn(
              "flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/80 px-3 py-2 text-xs text-foreground",
              className,
            )}
            data-slot="data-table-selection-bar"
          >
            <div className="flex items-center gap-2.5">
              <span className="font-medium tabular-nums">
                {labels.selectedCount(selectedRows.length, totalRows)}
              </span>
              <Button
                className="h-7 px-2 text-xs"
                onClick={() => {
                  table.resetRowSelection();
                }}
                size="sm"
                variant="ghost"
              >
                {labels.clearSelection}
              </Button>
            </div>
            {resolvedChildren ? (
              <div className="flex flex-wrap items-center gap-2">{resolvedChildren}</div>
            ) : null}
          </section>
        );
      }}
    </table.Subscribe>
  );
};
DataTableSelectionBar.displayName = "DataTableSelectionBar";
