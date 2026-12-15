"use client";

import { makeStateUpdater, useTable } from "@tanstack/react-table";
import type {
  ColumnFiltersState,
  ColumnPinningState,
  ExpandedState,
  OnChangeFn,
  PaginationState,
  RowData,
  RowSelectionState,
  SortingState,
  TableOptions,
  TableState,
} from "@tanstack/react-table";
import { cn } from "cn";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { UiLocaleProvider, useUiLocale } from "../lib/locale";
import { useActionColumnSizing } from "./data-table/action-column-sizing";
import { DataTableContent } from "./data-table/content";
import { DataTableProvider, type DataTableContextValue } from "./data-table/context";
import { dataTableFeatures } from "./data-table/features";
import type { DataTableFeatures, DataTableInstance } from "./data-table/features";
import { createDataTableLabels } from "./data-table/labels";
import { DataTablePagination } from "./data-table/pagination";
import {
  DataTableSearch,
  DataTableSelectionBar,
  DataTableToolbar,
  DataTableViewOptions,
} from "./data-table/toolbar";
import type { DataTableDensity, DataTableProps, DataTableViewState } from "./data-table/types";
import { useDataTableViewState } from "./data-table/view-state";

const DEFAULT_PAGE_SIZE = 10;
const DEFAULT_PAGE_SIZE_OPTIONS: readonly number[] = [10, 20, 50, 100];
const DEFAULT_OVERSCAN = 8;

const DENSITY_ROW_HEIGHT_MAP: Record<DataTableDensity, number> = {
  comfortable: 52,
  compact: 36,
  default: 44,
};

const UNPAGINATED_STATE: PaginationState = {
  pageIndex: 0,
  pageSize: Number.POSITIVE_INFINITY,
};

const DEFAULT_EMPTY_SORTING: SortingState = [];
const DEFAULT_EMPTY_FILTERS: ColumnFiltersState = [];
const DEFAULT_EMPTY_SELECTION: RowSelectionState = {};
const DEFAULT_EMPTY_EXPANDED: ExpandedState = {};
const DEFAULT_EMPTY_PINNING: ColumnPinningState = { end: [], start: [] };

type DataTableStateSliceKey =
  | "columnFilters"
  | "columnPinning"
  | "expanded"
  | "globalFilter"
  | "pagination"
  | "rowSelection"
  | "sorting";

const bindStateHandler = <TData extends RowData, K extends DataTableStateSliceKey, TValue>(
  key: K,
  isControlled: boolean,
  onChange: OnChangeFn<TValue> | undefined,
  tableRef: RefObject<DataTableInstance<TData> | null>,
): OnChangeFn<TValue> | undefined => {
  if (!onChange) {
    return undefined;
  }
  if (isControlled) {
    return onChange;
  }
  return (updater) => {
    const instance = tableRef.current;
    if (instance) {
      (makeStateUpdater(key, instance) as OnChangeFn<TValue>)(updater);
    }
    onChange(updater);
  };
};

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
  registerActionContent?: DataTableContextValue["registerActionContent"];
  props: DataTableProps<TData>;
  defaultDensity: DataTableDensity;
  density: DataTableDensity;
  setDensity: (density: DataTableDensity) => void;
  resetView: () => void;
}

const DataTableShell = <TData extends RowData>({
  defaultDensity,
  density,
  props,
  registerActionContent,
  resetView,
  setDensity,
  table,
}: DataTableShellProps<TData>) => {
  const {
    bordered = false,
    children,
    className,
    empty,
    enableColumnResizing = false,
    enablePagination = false,
    estimateRowHeight,
    getRowClassName,
    labels: labelOverrides,
    loading = false,
    locale,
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
    data: _data,
    defaultColumnFilters: _defaultColumnFilters,
    defaultColumnPinning: _defaultColumnPinning,
    defaultExpanded: _defaultExpanded,
    defaultGlobalFilter: _defaultGlobalFilter,
    defaultPagination: _defaultPagination,
    defaultRowSelection: _defaultRowSelection,
    defaultSorting: _defaultSorting,
    defaultViewState: _defaultViewState,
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
    onExpandedChange: _onExpandedChange,
    onGlobalFilterChange: _onGlobalFilterChange,
    onPaginationChange: _onPaginationChange,
    onRowSelectionChange: _onRowSelectionChange,
    onSortingChange: _onSortingChange,
    onViewStateChange: _onViewStateChange,
    onViewStateCommit: _onViewStateCommit,
    pageCount: _pageCount,
    pagination: _pagination,
    rowCount: _rowCount,
    rowSelection: _rowSelection,
    sorting: _sorting,
    table: _externalTable,
    tableOptions: _tableOptions,
    viewState: _viewState,
    ...restDivProps
  } = props;

  const currentLocale = useUiLocale(locale);
  const labels = useMemo(
    () => ({ ...createDataTableLabels(currentLocale), ...labelOverrides }),
    [currentLocale, labelOverrides],
  );

  const resolvedEstimateRowHeight = estimateRowHeight ?? DENSITY_ROW_HEIGHT_MAP[density];

  const contextValue = useMemo(
    () => ({
      bordered,
      defaultDensity,
      density,
      empty,
      enableColumnResizing,
      enablePagination,
      estimateRowHeight: resolvedEstimateRowHeight,
      getRowClassName,
      labels,
      loading,
      locale: currentLocale,
      maxHeight,
      onRowClick,
      overscan,
      pageSizeOptions,
      registerActionContent,
      renderSubComponent,
      resetView,
      setDensity,
      stickyHeader,
      striped,
      table,
      virtualized,
    }),
    [
      bordered,
      defaultDensity,
      density,
      empty,
      enableColumnResizing,
      enablePagination,
      resolvedEstimateRowHeight,
      getRowClassName,
      labels,
      loading,
      currentLocale,
      maxHeight,
      onRowClick,
      overscan,
      pageSizeOptions,
      registerActionContent,
      renderSubComponent,
      resetView,
      setDensity,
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
    <UiLocaleProvider locale={currentLocale}>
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
    </UiLocaleProvider>
  );
};

const useDataTableStates = <TData extends RowData>(
  props: DataTableProps<TData>,
  tableRef: RefObject<DataTableInstance<TData> | null>,
  defaultView: DataTableViewState,
) => {
  const enablePagination = props.enablePagination ?? false;
  const {
    columnFilters,
    columnPinning,
    defaultColumnFilters,
    defaultColumnPinning,
    defaultExpanded,
    defaultGlobalFilter,
    defaultPagination,
    defaultRowSelection,
    defaultSorting,
    expanded,
    globalFilter,
    onColumnFiltersChange,
    onColumnPinningChange,
    onExpandedChange,
    onGlobalFilterChange,
    onPaginationChange,
    onRowSelectionChange,
    onSortingChange,
    pagination,
    rowSelection,
    sorting,
  } = props;

  const initialState = useMemo(
    () => ({
      columnFilters: defaultColumnFilters ?? DEFAULT_EMPTY_FILTERS,
      columnOrder: defaultView.columnOrder,
      columnSizing: defaultView.columnSizing,
      columnVisibility: defaultView.columnVisibility,
      columnPinning: defaultColumnPinning ?? DEFAULT_EMPTY_PINNING,
      expanded: defaultExpanded ?? DEFAULT_EMPTY_EXPANDED,
      globalFilter: defaultGlobalFilter ?? "",
      pagination:
        defaultPagination ??
        (enablePagination ? { pageIndex: 0, pageSize: DEFAULT_PAGE_SIZE } : UNPAGINATED_STATE),
      rowSelection: defaultRowSelection ?? DEFAULT_EMPTY_SELECTION,
      sorting: defaultSorting ?? DEFAULT_EMPTY_SORTING,
    }),
    [
      defaultColumnFilters,
      defaultColumnPinning,
      defaultExpanded,
      defaultGlobalFilter,
      defaultPagination,
      defaultRowSelection,
      defaultSorting,
      defaultView,
      enablePagination,
    ],
  );

  // Partial controlled state: only forward slices explicitly controlled by caller so
  // uncontrolled slices stay natively managed inside TanStack Table v9's internal store.
  const state = useMemo<Partial<TableState<DataTableFeatures>>>(() => {
    const controlled: Partial<TableState<DataTableFeatures>> = {};
    if (sorting !== undefined) controlled.sorting = sorting;
    if (columnFilters !== undefined) controlled.columnFilters = columnFilters;
    if (globalFilter !== undefined) controlled.globalFilter = globalFilter;
    if (rowSelection !== undefined) controlled.rowSelection = rowSelection;
    if (pagination !== undefined) {
      controlled.pagination = pagination;
    } else if (!enablePagination) {
      controlled.pagination = UNPAGINATED_STATE;
    }
    if (expanded !== undefined) controlled.expanded = expanded;
    if (columnPinning !== undefined) controlled.columnPinning = columnPinning;
    return controlled;
  }, [
    columnFilters,
    columnPinning,
    enablePagination,
    expanded,
    globalFilter,
    pagination,
    rowSelection,
    sorting,
  ]);

  const handlers = useMemo(() => {
    const resolved: Partial<
      Pick<
        TableOptions<DataTableFeatures, TData>,
        | "onColumnFiltersChange"
        | "onColumnPinningChange"
        | "onExpandedChange"
        | "onGlobalFilterChange"
        | "onPaginationChange"
        | "onRowSelectionChange"
        | "onSortingChange"
      >
    > = {};

    const sortingHandler = bindStateHandler(
      "sorting",
      sorting !== undefined,
      onSortingChange,
      tableRef,
    );
    if (sortingHandler) resolved.onSortingChange = sortingHandler;

    const columnFiltersHandler = bindStateHandler(
      "columnFilters",
      columnFilters !== undefined,
      onColumnFiltersChange,
      tableRef,
    );
    if (columnFiltersHandler) resolved.onColumnFiltersChange = columnFiltersHandler;

    const globalFilterHandler = bindStateHandler(
      "globalFilter",
      globalFilter !== undefined,
      onGlobalFilterChange,
      tableRef,
    );
    if (globalFilterHandler) resolved.onGlobalFilterChange = globalFilterHandler;

    const rowSelectionHandler = bindStateHandler(
      "rowSelection",
      rowSelection !== undefined,
      onRowSelectionChange,
      tableRef,
    );
    if (rowSelectionHandler) resolved.onRowSelectionChange = rowSelectionHandler;

    const paginationHandler = bindStateHandler(
      "pagination",
      pagination !== undefined || !enablePagination,
      onPaginationChange,
      tableRef,
    );
    if (paginationHandler) resolved.onPaginationChange = paginationHandler;

    const expandedHandler = bindStateHandler(
      "expanded",
      expanded !== undefined,
      onExpandedChange,
      tableRef,
    );
    if (expandedHandler) resolved.onExpandedChange = expandedHandler;

    const columnPinningHandler = bindStateHandler(
      "columnPinning",
      columnPinning !== undefined,
      onColumnPinningChange,
      tableRef,
    );
    if (columnPinningHandler) resolved.onColumnPinningChange = columnPinningHandler;

    return resolved;
  }, [
    columnFilters,
    columnPinning,
    enablePagination,
    expanded,
    globalFilter,
    onColumnFiltersChange,
    onColumnPinningChange,
    onExpandedChange,
    onGlobalFilterChange,
    onPaginationChange,
    onRowSelectionChange,
    onSortingChange,
    pagination,
    rowSelection,
    sorting,
    tableRef,
  ]);

  return { handlers, initialState, state };
};

const DataTableInternal = <TData extends RowData>(props: DataTableProps<TData>) => {
  const tableRef = useRef<DataTableInstance<TData> | null>(null);
  const { commit, current, defaultColumn, defaults, reset, setSlice } =
    useDataTableViewState(props);
  const { handlers, initialState, state } = useDataTableStates(props, tableRef, defaults);
  const { columnOrder, columnSizing, columnVisibility, density } = current;
  const { columns, register } = useActionColumnSizing(props.columns, density);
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
    columns: columns as TableOptions<DataTableFeatures, TData>["columns"],
    data: props.data as TData[],
    defaultColumn,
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
    onColumnOrderChange: (updater) => setSlice("columnOrder", updater),
    onColumnSizingChange: (updater) => setSlice("columnSizing", updater),
    onColumnVisibilityChange: (updater) => setSlice("columnVisibility", updater),
    state: { ...state, columnOrder, columnSizing, columnVisibility },
  });

  useEffect(() => {
    tableRef.current = table;
  }, [table]);

  const isResizing = table.state.columnResizing.isResizingColumn !== false;
  useEffect(() => {
    commit(isResizing);
  }, [commit, isResizing]);

  const resetView = useCallback(() => {
    table.resetColumnPinning();
    reset();
  }, [reset, table]);
  const setDensity = useCallback((next: DataTableDensity) => setSlice("density", next), [setSlice]);

  return (
    <DataTableShell
      defaultDensity={defaults.density}
      density={density}
      props={props}
      registerActionContent={props.enableColumnResizing || props.virtualized ? register : undefined}
      resetView={resetView}
      setDensity={setDensity}
      table={table}
    />
  );
};

function ExternalDataTable<TData extends RowData>({
  props,
  table,
}: Pick<DataTableShellProps<TData>, "props" | "table">) {
  const defaultDensity = props.defaultViewState?.density ?? "default";
  const [density, setDensity] = useState(defaultDensity);
  const resetView = useCallback(() => {
    table.resetColumnVisibility();
    table.resetColumnOrder();
    table.resetColumnPinning();
    table.resetColumnSizing();
    setDensity(defaultDensity);
  }, [defaultDensity, table]);
  return (
    <DataTableShell
      defaultDensity={defaultDensity}
      density={density}
      props={props}
      resetView={resetView}
      setDensity={setDensity}
      table={table}
    />
  );
}

/**
 * Full-featured hybrid DataTable powered by `@tanstack/react-table` v9 and
 * `@tanstack/react-virtual` v3. Supports zero-boilerplate rendering (omit
 * `children`) and explicit composable layouts via `DataTableToolbar`,
 * `DataTableSearch`, `DataTableFacetedFilter`, `DataTableViewOptions`,
 * `DataTableSelectionBar`, `DataTableContent`, and `DataTablePagination`.
 */
export const DataTable = <TData extends RowData = RowData>(props: DataTableProps<TData>) => {
  if (props.table) {
    return <ExternalDataTable props={props} table={props.table} />;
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
export { createDataTableLabels, DEFAULT_DATA_TABLE_LABELS } from "./data-table/labels";
export type { DataTableLabels, DataTableLocale } from "./data-table/labels";
export {
  createTreeColumn,
  TreeTableCell,
  type CreateTreeColumnOptions,
  type TreeTableCellProps,
} from "./tree-table";
export type {
  DataTableDensity,
  DataTableOwnProps,
  DataTableProps,
  DataTableViewCommit,
  DataTableViewState,
} from "./data-table/types";

// Re-export commonly used TanStack Table v9 utilities and state types so consumers
// do not need to install `@tanstack/react-table` directly.
export {
  FlexRender,
  Subscribe,
  createColumnHelper,
  flexRender,
  functionalUpdate,
  metaHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
export type {
  ColumnDef,
  ColumnFiltersState,
  ColumnOrderState,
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
