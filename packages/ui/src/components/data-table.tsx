"use client";

import { useTable } from "@tanstack/react-table";
import type {
  ColumnFiltersState,
  ColumnPinningState,
  ColumnSizingState,
  ColumnVisibilityState,
  ExpandedState,
  OnChangeFn,
  PaginationState,
  RowData,
  RowSelectionState,
  SortingState,
  TableOptions,
  Updater,
} from "@tanstack/react-table";
import { cn } from "cn";
import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { DataTableContent } from "./data-table/content";
import { DataTableProvider } from "./data-table/context";
import { dataTableFeatures } from "./data-table/features";
import type { DataTableFeatures, DataTableInstance } from "./data-table/features";
import { DATA_TABLE_LABELS } from "./data-table/labels";
import { DataTablePagination } from "./data-table/pagination";
import {
  DataTableSearch,
  DataTableSelectionBar,
  DataTableToolbar,
  DataTableViewOptions,
} from "./data-table/toolbar";
import type { DataTableDensity, DataTableProps } from "./data-table/types";

const DEFAULT_PAGE_SIZE = 10;
const DEFAULT_PAGE_SIZE_OPTIONS: readonly number[] = [10, 20, 50, 100];
const DEFAULT_OVERSCAN = 8;

const DENSITY_ROW_HEIGHT_MAP: Record<DataTableDensity, number> = {
  comfortable: 52,
  compact: 36,
  default: 44,
};

const applyUpdater = <T,>(updater: Updater<T>, previous: T): T =>
  typeof updater === "function" ? (updater as (prev: T) => T)(previous) : updater;

const useControllableTableState = <T,>(
  controlledValue: T | undefined,
  defaultValue: T,
  onChange: OnChangeFn<T> | undefined,
): [T, OnChangeFn<T>] => {
  const [uncontrolledValue, setUncontrolledValue] = useState<T>(defaultValue);
  const isControlled = controlledValue !== undefined;
  const value = isControlled ? controlledValue : uncontrolledValue;

  const handleChange = useCallback<OnChangeFn<T>>(
    (updater) => {
      if (!isControlled) {
        setUncontrolledValue((prev) => applyUpdater(updater, prev));
      }
      onChange?.(updater);
    },
    [isControlled, onChange],
  );

  return [value, handleChange];
};

const DEFAULT_EMPTY_SORTING: SortingState = [];
const DEFAULT_EMPTY_FILTERS: ColumnFiltersState = [];
const DEFAULT_EMPTY_VISIBILITY: ColumnVisibilityState = {};
const DEFAULT_EMPTY_SELECTION: RowSelectionState = {};
const DEFAULT_EMPTY_EXPANDED: ExpandedState = {};
const DEFAULT_EMPTY_PINNING: ColumnPinningState = { end: [], start: [] };
const DEFAULT_EMPTY_SIZING: ColumnSizingState = {};

interface DataTableAutoLayoutProps<TData extends RowData> {
  searchable: boolean | string;
  searchPlaceholder?: string;
  showViewOptions: boolean;
  toolbar?: ReactNode;
  selectionActions?: DataTableProps<TData>["selectionActions"];
  empty?: ReactNode;
  enablePagination: boolean;
}

const DataTableAutoLayout = <TData extends RowData>({
  empty,
  enablePagination,
  searchable,
  searchPlaceholder,
  selectionActions,
  showViewOptions,
  toolbar,
}: DataTableAutoLayoutProps<TData>) => {
  const hasAutoToolbar = Boolean(searchable) || showViewOptions || Boolean(toolbar);
  const searchColumnId = typeof searchable === "string" ? searchable : undefined;

  return (
    <>
      {hasAutoToolbar ? (
        <DataTableToolbar>
          <div className="flex flex-1 flex-wrap items-center gap-2">
            {searchable ? (
              <DataTableSearch columnId={searchColumnId} placeholder={searchPlaceholder} />
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {toolbar}
            {showViewOptions ? <DataTableViewOptions /> : null}
          </div>
        </DataTableToolbar>
      ) : null}
      {selectionActions ? <DataTableSelectionBar>{selectionActions}</DataTableSelectionBar> : null}
      <DataTableContent empty={empty} />
      {enablePagination ? <DataTablePagination /> : null}
    </>
  );
};

interface DataTableShellProps<TData extends RowData> {
  table: DataTableInstance<TData>;
  props: DataTableProps<TData>;
}

const DataTableShell = <TData extends RowData>({ props, table }: DataTableShellProps<TData>) => {
  const {
    bordered = false,
    children,
    className,
    density = "default",
    empty,
    enableColumnResizing = false,
    enablePagination = false,
    estimateRowHeight,
    getRowClassName,
    labels: labelOverrides,
    loading = false,
    locale = "zh",
    maxHeight,
    onRowClick,
    overscan = DEFAULT_OVERSCAN,
    pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
    renderSubComponent,
    searchable = false,
    searchPlaceholder,
    selectionActions,
    showViewOptions = false,
    stickyHeader = false,
    striped = false,
    toolbar,
    virtualized = false,
    // Omit table-engine props from DOM spread
    columnFilters: _columnFilters,
    columnPinning: _columnPinning,
    columnResizeMode: _columnResizeMode,
    columns: _columns,
    columnSizing: _columnSizing,
    columnVisibility: _columnVisibility,
    data: _data,
    defaultColumnFilters: _defaultColumnFilters,
    defaultColumnPinning: _defaultColumnPinning,
    defaultColumnSizing: _defaultColumnSizing,
    defaultColumnVisibility: _defaultColumnVisibility,
    defaultExpanded: _defaultExpanded,
    defaultGlobalFilter: _defaultGlobalFilter,
    defaultPagination: _defaultPagination,
    defaultRowSelection: _defaultRowSelection,
    defaultSorting: _defaultSorting,
    enableColumnFilters: _enableColumnFilters,
    enableColumnPinning: _enableColumnPinning,
    enableExpanding: _enableExpanding,
    enableFiltering: _enableFiltering,
    enableGlobalFilter: _enableGlobalFilter,
    enableHiding: _enableHiding,
    enableMultiRowSelection: _enableMultiRowSelection,
    enableMultiSort: _enableMultiSort,
    enableRowSelection: _enableRowSelection,
    enableSorting: _enableSorting,
    expanded: _expanded,
    getRowCanExpand: _getRowCanExpand,
    getRowId: _getRowId,
    getSubRows: _getSubRows,
    globalFilter: _globalFilter,
    manualFiltering: _manualFiltering,
    manualPagination: _manualPagination,
    manualSorting: _manualSorting,
    onColumnFiltersChange: _onColumnFiltersChange,
    onColumnPinningChange: _onColumnPinningChange,
    onColumnSizingChange: _onColumnSizingChange,
    onColumnVisibilityChange: _onColumnVisibilityChange,
    onExpandedChange: _onExpandedChange,
    onGlobalFilterChange: _onGlobalFilterChange,
    onPaginationChange: _onPaginationChange,
    onRowSelectionChange: _onRowSelectionChange,
    onSortingChange: _onSortingChange,
    pageCount: _pageCount,
    pagination: _pagination,
    rowCount: _rowCount,
    rowSelection: _rowSelection,
    sorting: _sorting,
    table: _externalTable,
    tableOptions: _tableOptions,
    ...restDivProps
  } = props;

  const labels = useMemo(
    () => ({ ...DATA_TABLE_LABELS[locale], ...labelOverrides }),
    [locale, labelOverrides],
  );

  const resolvedEstimateRowHeight = estimateRowHeight ?? DENSITY_ROW_HEIGHT_MAP[density];

  const contextValue = useMemo(
    () => ({
      bordered,
      density,
      empty,
      enableColumnResizing,
      enablePagination,
      estimateRowHeight: resolvedEstimateRowHeight,
      getRowClassName,
      labels,
      loading,
      maxHeight,
      onRowClick,
      overscan,
      pageSizeOptions,
      renderSubComponent,
      stickyHeader,
      striped,
      table,
      virtualized,
    }),
    [
      bordered,
      density,
      empty,
      enableColumnResizing,
      enablePagination,
      resolvedEstimateRowHeight,
      getRowClassName,
      labels,
      loading,
      maxHeight,
      onRowClick,
      overscan,
      pageSizeOptions,
      renderSubComponent,
      stickyHeader,
      striped,
      table,
      virtualized,
    ],
  );

  const content =
    children === undefined ? (
      <DataTableAutoLayout
        empty={empty}
        enablePagination={enablePagination}
        searchable={searchable}
        searchPlaceholder={searchPlaceholder}
        selectionActions={selectionActions}
        showViewOptions={showViewOptions}
        toolbar={toolbar}
      />
    ) : (
      children
    );

  return (
    <DataTableProvider value={contextValue}>
      <div
        className={cn("flex w-full min-w-0 flex-col gap-3 font-sans", className)}
        data-density={density}
        data-slot="data-table"
        {...restDivProps}
      >
        {content}
      </div>
    </DataTableProvider>
  );
};

const useDataTableStates = <TData extends RowData>(props: DataTableProps<TData>) => {
  const enablePagination = props.enablePagination ?? false;
  const { defaultPagination } = props;

  const initialPagination = useMemo<PaginationState>(
    () =>
      defaultPagination ?? {
        pageIndex: 0,
        pageSize: enablePagination ? DEFAULT_PAGE_SIZE : Number.POSITIVE_INFINITY,
      },
    [defaultPagination, enablePagination],
  );

  const [sorting, onSortingChange] = useControllableTableState(
    props.sorting,
    props.defaultSorting ?? DEFAULT_EMPTY_SORTING,
    props.onSortingChange,
  );
  const [columnFilters, onColumnFiltersChange] = useControllableTableState(
    props.columnFilters,
    props.defaultColumnFilters ?? DEFAULT_EMPTY_FILTERS,
    props.onColumnFiltersChange,
  );
  const [globalFilter, onGlobalFilterChange] = useControllableTableState(
    props.globalFilter,
    props.defaultGlobalFilter ?? "",
    props.onGlobalFilterChange,
  );
  const [columnVisibility, onColumnVisibilityChange] = useControllableTableState(
    props.columnVisibility,
    props.defaultColumnVisibility ?? DEFAULT_EMPTY_VISIBILITY,
    props.onColumnVisibilityChange,
  );
  const [rowSelection, onRowSelectionChange] = useControllableTableState(
    props.rowSelection,
    props.defaultRowSelection ?? DEFAULT_EMPTY_SELECTION,
    props.onRowSelectionChange,
  );
  const [pagination, onPaginationChange] = useControllableTableState(
    props.pagination,
    initialPagination,
    props.onPaginationChange,
  );
  const [expanded, onExpandedChange] = useControllableTableState(
    props.expanded,
    props.defaultExpanded ?? DEFAULT_EMPTY_EXPANDED,
    props.onExpandedChange,
  );
  const [columnPinning, onColumnPinningChange] = useControllableTableState(
    props.columnPinning,
    props.defaultColumnPinning ?? DEFAULT_EMPTY_PINNING,
    props.onColumnPinningChange,
  );
  const [columnSizing, onColumnSizingChange] = useControllableTableState(
    props.columnSizing,
    props.defaultColumnSizing ?? DEFAULT_EMPTY_SIZING,
    props.onColumnSizingChange,
  );

  const effectivePagination = useMemo<PaginationState>(
    () =>
      enablePagination || props.pagination !== undefined
        ? pagination
        : { pageIndex: 0, pageSize: Number.POSITIVE_INFINITY },
    [enablePagination, pagination, props.pagination],
  );

  return {
    handlers: {
      onColumnFiltersChange,
      onColumnPinningChange,
      onColumnSizingChange,
      onColumnVisibilityChange,
      onExpandedChange,
      onGlobalFilterChange,
      onPaginationChange,
      onRowSelectionChange,
      onSortingChange,
    },
    initialState: {
      columnFilters: props.defaultColumnFilters ?? DEFAULT_EMPTY_FILTERS,
      columnPinning: props.defaultColumnPinning ?? DEFAULT_EMPTY_PINNING,
      columnSizing: props.defaultColumnSizing ?? DEFAULT_EMPTY_SIZING,
      columnVisibility: props.defaultColumnVisibility ?? DEFAULT_EMPTY_VISIBILITY,
      expanded: props.defaultExpanded ?? DEFAULT_EMPTY_EXPANDED,
      globalFilter: props.defaultGlobalFilter ?? "",
      pagination: initialPagination,
      rowSelection: props.defaultRowSelection ?? DEFAULT_EMPTY_SELECTION,
      sorting: props.defaultSorting ?? DEFAULT_EMPTY_SORTING,
    },
    state: {
      columnFilters,
      columnPinning,
      columnSizing,
      columnVisibility,
      expanded,
      globalFilter,
      pagination: effectivePagination,
      rowSelection,
      sorting,
    },
  };
};

const DataTableInternal = <TData extends RowData>(props: DataTableProps<TData>) => {
  const { handlers, initialState, state } = useDataTableStates(props);
  const { getRowCanExpand, renderSubComponent } = props;

  const resolvedGetRowCanExpand = useMemo(() => {
    if (getRowCanExpand) {
      return getRowCanExpand;
    }
    if (renderSubComponent) {
      return () => true;
    }
  }, [getRowCanExpand, renderSubComponent]);

  const table = useTable<DataTableFeatures, TData>({
    ...props.tableOptions,
    columnResizeMode: props.columnResizeMode ?? "onChange",
    columns: props.columns as TableOptions<DataTableFeatures, TData>["columns"],
    data: props.data as TData[],
    enableColumnFilters: props.enableColumnFilters ?? true,
    enableColumnPinning: props.enableColumnPinning ?? true,
    enableColumnResizing: props.enableColumnResizing ?? false,
    enableExpanding: props.enableExpanding ?? true,
    enableFilters: props.enableFiltering ?? true,
    enableGlobalFilter: props.enableGlobalFilter ?? true,
    enableHiding: props.enableHiding ?? true,
    enableMultiRowSelection: props.enableMultiRowSelection ?? true,
    enableMultiSort: props.enableMultiSort ?? true,
    enableRowSelection: props.enableRowSelection ?? true,
    enableSorting: props.enableSorting ?? true,
    features: dataTableFeatures,
    getRowCanExpand: resolvedGetRowCanExpand,
    getRowId: props.getRowId,
    getSubRows: props.getSubRows,
    initialState,
    manualFiltering: props.manualFiltering ?? false,
    manualPagination: props.manualPagination ?? false,
    manualSorting: props.manualSorting ?? false,
    pageCount: props.pageCount,
    rowCount: props.rowCount,
    ...handlers,
    state,
  });

  return <DataTableShell props={props} table={table} />;
};

/**
 * Full-featured hybrid DataTable powered by `@tanstack/react-table` v9 and
 * `@tanstack/react-virtual` v3. Supports zero-boilerplate rendering (omit
 * `children`) and explicit composable layouts via `DataTableToolbar`,
 * `DataTableSearch`, `DataTableFacetedFilter`, `DataTableViewOptions`,
 * `DataTableSelectionBar`, `DataTableContent`, and `DataTablePagination`.
 */
export const DataTable = <TData extends RowData = RowData>(props: DataTableProps<TData>) => {
  if (props.table) {
    return <DataTableShell props={props} table={props.table} />;
  }
  return <DataTableInternal {...props} />;
};
DataTable.displayName = "DataTable";

export {
  DataTableColumnHeader,
  DataTableRowActions,
  createActionsColumn,
  createExpandColumn,
  createSelectionColumn,
} from "./data-table/column-helpers";
export type {
  CreateActionsColumnOptions,
  CreateExpandColumnOptions,
  CreateSelectionColumnOptions,
  DataTableColumnHeaderProps,
  DataTableRowAction,
  DataTableRowActionItem,
  DataTableRowActionSeparator,
  DataTableRowActionsInput,
  DataTableRowActionsProps,
} from "./data-table/column-helpers";
export { DataTableContent, DataTableEmpty, DataTableLoading } from "./data-table/content";
export type {
  DataTableContentProps,
  DataTableEmptyProps,
  DataTableLoadingProps,
} from "./data-table/content";
export { useDataTable } from "./data-table/context";
export type { DataTableContextValue } from "./data-table/context";
export {
  createDataTableColumnHelper,
  dataTableFeatures,
  filterFn_inArray,
} from "./data-table/features";
export type {
  DataTableCell,
  DataTableColumn,
  DataTableColumnDef,
  DataTableColumnDefList,
  DataTableColumnMeta,
  DataTableFeatures,
  DataTableHeader,
  DataTableHeaderGroup,
  DataTableInstance,
  DataTableRow,
} from "./data-table/features";
export { DataTablePagination } from "./data-table/pagination";
export type { DataTablePaginationProps } from "./data-table/pagination";
export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  tableVariants,
} from "./data-table/table-primitives";
export type {
  TableBodyProps,
  TableCaptionProps,
  TableCellProps,
  TableFooterProps,
  TableHeadProps,
  TableHeaderProps,
  TableOwnProps,
  TableProps,
  TableRowProps,
} from "./data-table/table-primitives";
export {
  DataTableFacetedFilter,
  DataTableSearch,
  DataTableSearchInput,
  DataTableSelectionBar,
  DataTableToolbar,
  DataTableViewOptions,
  reconcileSearchDraft,
} from "./data-table/toolbar";
export type {
  DataTableFacetedFilterOption,
  DataTableFacetedFilterProps,
  DataTableSearchInputProps,
  DataTableSearchProps,
  DataTableSelectionBarProps,
  DataTableToolbarProps,
  DataTableViewOptionsProps,
  SearchDraftState,
} from "./data-table/toolbar";
export { DEFAULT_DATA_TABLE_LABELS } from "./data-table/labels";
export type { DataTableLabels, DataTableLocale } from "./data-table/labels";
export type { DataTableDensity, DataTableOwnProps, DataTableProps } from "./data-table/types";

// Re-export commonly used TanStack Table v9 utilities and state types so consumers
// do not need to install `@tanstack/react-table` directly.
export {
  FlexRender,
  Subscribe,
  createColumnHelper,
  flexRender,
  metaHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
export type {
  ColumnDef,
  ColumnFiltersState,
  ColumnPinningPosition,
  ColumnPinningState,
  ColumnResizeMode,
  ColumnSizingState,
  ColumnSort,
  ColumnVisibilityState,
  ExpandedState,
  OnChangeFn,
  PaginationState,
  RowData,
  RowSelectionState,
  SortDirection,
  SortingState,
  Updater,
} from "@tanstack/react-table";
