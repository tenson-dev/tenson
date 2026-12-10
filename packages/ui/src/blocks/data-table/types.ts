import type {
  ColumnFiltersState,
  ColumnOrderState,
  ColumnPinningState,
  ColumnResizeMode,
  ColumnSizingState,
  ColumnVisibilityState,
  ExpandedState,
  OnChangeFn,
  PaginationState,
  RowData,
  RowSelectionState,
  SortingState,
  TableOptions,
} from "@tanstack/react-table";
import type { ComponentPropsWithoutRef, MouseEvent, ReactNode } from "react";

import type {
  DataTableColumnDefList,
  DataTableFeatures,
  DataTableInstance,
  DataTableRow,
} from "./features";
import type { DataTableLabels, DataTableLocale } from "./labels";

export type DataTableDensity = "compact" | "default" | "comfortable";

export interface DataTableOwnProps<TData extends RowData = RowData> {
  /**
   * TanStack Table v9 column definitions (recommended via `createDataTableColumnHelper<TData>()`).
   */
  columns: DataTableColumnDefList<TData>;
  /**
   * Array of row data records to display.
   */
  data: readonly TData[];
  /**
   * Optional externally created TanStack Table v9 instance. When provided, `DataTable` uses it directly instead of creating an internal `useTable` instance.
   */
  table?: DataTableInstance<TData>;
  /**
   * Custom row identifier resolver used for selection, expansion, and React keys.
   */
  getRowId?: (originalRow: TData, index: number, parent?: DataTableRow<TData>) => string;
  /**
   * Returns nested child rows for hierarchical / tree table rendering.
   */
  getSubRows?: (originalRow: TData, index: number) => TData[] | undefined;
  /**
   * Custom predicate deciding whether a row can be expanded (defaults to `true` when `renderSubComponent` is provided, or `row.subRows.length > 0`).
   */
  getRowCanExpand?: (row: DataTableRow<TData>) => boolean;
  /**
   * Row density preset controlling vertical cell padding and font rhythm.
   * @default "default"
   */
  density?: DataTableDensity;
  defaultDensity?: DataTableDensity;
  onDensityChange?: (density: DataTableDensity) => void;
  onResetView?: () => void;
  /**
   * Applies alternating subtle background striping to body rows.
   * @default false
   */
  striped?: boolean;
  /**
   * Renders vertical cell borders in addition to horizontal row dividers.
   * @default false
   */
  bordered?: boolean;
  /**
   * Keeps the table header fixed at the top while scrolling vertically.
   * @default false
   */
  stickyHeader?: boolean;
  /**
   * Displays skeleton rows when data is empty, or a non-blocking top progress bar while refreshing existing data.
   * @default false
   */
  loading?: boolean;
  /**
   * Enables column sorting.
   * @default true
   */
  enableSorting?: boolean;
  /**
   * Enables multi-column sorting (Shift+click).
   * @default true
   */
  enableMultiSort?: boolean;
  /**
   * Enables client/server filtering.
   * @default true
   */
  enableFiltering?: boolean;
  /**
   * Enables per-column filters.
   * @default true
   */
  enableColumnFilters?: boolean;
  /**
   * Enables global search filtering across filterable columns.
   * @default true
   */
  enableGlobalFilter?: boolean;
  /**
   * Enables pagination slicing and renders `DataTablePagination` in zero-boilerplate mode.
   * @default false
   */
  enablePagination?: boolean;
  /**
   * Enables row selection. Can also be a predicate per row.
   * @default true
   */
  enableRowSelection?: boolean | ((row: DataTableRow<TData>) => boolean);
  /**
   * Enables selecting multiple rows at once. Set to `false` for single-row radio-like selection.
   * @default true
   */
  enableMultiRowSelection?: boolean | ((row: DataTableRow<TData>) => boolean);
  /**
   * Enables row expansion and tree sub-rows.
   * @default true
   */
  enableExpanding?: boolean;
  /**
   * Enables hiding/showing columns via `DataTableViewOptions`.
   * @default true
   */
  enableHiding?: boolean;
  /**
   * Enables logical start/end column pinning (`columnPinning`).
   * @default true
   */
  enableColumnPinning?: boolean;
  /**
   * Enables interactive drag-to-resize column headers.
   * @default false
   */
  enableColumnResizing?: boolean;
  /**
   * When column sizing updates are committed during drag (`"onChange"` or `"onEnd"`).
   * @default "onChange"
   */
  columnResizeMode?: ColumnResizeMode;
  /**
   * Disables client-side sorting so you can sort on the server via `onSortingChange`.
   * @default false
   */
  manualSorting?: boolean;
  /**
   * Disables client-side filtering so you can filter on the server via `onColumnFiltersChange` / `onGlobalFilterChange`.
   * @default false
   */
  manualFiltering?: boolean;
  /**
   * Disables client-side pagination slicing so you can paginate on the server via `onPaginationChange`.
   * @default false
   */
  manualPagination?: boolean;
  /**
   * Total number of records on the server when `manualPagination` is enabled.
   */
  rowCount?: number;
  /**
   * Total number of pages on the server when `manualPagination` is enabled.
   */
  pageCount?: number;
  /** Controlled sorting state. */
  sorting?: SortingState;
  /** Initial uncontrolled sorting state. */
  defaultSorting?: SortingState;
  /** Callback fired when sorting state changes. */
  onSortingChange?: OnChangeFn<SortingState>;
  /** Controlled column filters state. */
  columnFilters?: ColumnFiltersState;
  /** Initial uncontrolled column filters state. */
  defaultColumnFilters?: ColumnFiltersState;
  /** Callback fired when column filters change. */
  onColumnFiltersChange?: OnChangeFn<ColumnFiltersState>;
  /** Controlled global filter query string. */
  globalFilter?: string;
  /** Initial uncontrolled global filter query string. */
  defaultGlobalFilter?: string;
  /** Callback fired when global filter changes. */
  onGlobalFilterChange?: OnChangeFn<string>;
  /** Controlled column visibility state. */
  columnVisibility?: ColumnVisibilityState;
  /** Controlled order of leaf column IDs. */
  columnOrder?: ColumnOrderState;
  /** Initial uncontrolled column visibility state. */
  defaultColumnVisibility?: ColumnVisibilityState;
  defaultColumnOrder?: ColumnOrderState;
  /** Callback fired when column visibility changes. */
  onColumnVisibilityChange?: OnChangeFn<ColumnVisibilityState>;
  onColumnOrderChange?: OnChangeFn<ColumnOrderState>;
  /** Controlled row selection state (`Record<string, true>`). */
  rowSelection?: RowSelectionState;
  /** Initial uncontrolled row selection state. */
  defaultRowSelection?: RowSelectionState;
  /** Callback fired when row selection changes. */
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  /** Controlled pagination state (`pageIndex` is 0-indexed). */
  pagination?: PaginationState;
  /** Initial uncontrolled pagination state. */
  defaultPagination?: PaginationState;
  /** Callback fired when pagination state changes. */
  onPaginationChange?: OnChangeFn<PaginationState>;
  /** Controlled expanded rows state. */
  expanded?: ExpandedState;
  /** Initial uncontrolled expanded rows state. */
  defaultExpanded?: ExpandedState;
  /** Callback fired when expanded rows change. */
  onExpandedChange?: OnChangeFn<ExpandedState>;
  /** Controlled logical column pinning state (`{ start: string[]; end: string[] }`). */
  columnPinning?: ColumnPinningState;
  /** Initial uncontrolled logical column pinning state. */
  defaultColumnPinning?: ColumnPinningState;
  /** Callback fired when column pinning changes. */
  onColumnPinningChange?: OnChangeFn<ColumnPinningState>;
  /** Controlled column sizing state (`Record<string, number>`). */
  columnSizing?: ColumnSizingState;
  /** Initial uncontrolled column sizing state. */
  defaultColumnSizing?: ColumnSizingState;
  /** Callback fired when column sizing changes. */
  onColumnSizingChange?: OnChangeFn<ColumnSizingState>;
  /**
   * Enables `@tanstack/react-virtual` v3 row virtualization for large datasets (10,000+ rows).
   * @default false
   */
  virtualized?: boolean;
  /**
   * Estimated height in pixels for each virtualized row (defaults to 36 / 44 / 52 based on `density`).
   */
  estimateRowHeight?: number;
  /**
   * Number of extra rows rendered above and below the scroll viewport when `virtualized` is true.
   * @default 8
   */
  overscan?: number;
  /**
   * Maximum height of the scrollable table container (required or defaults to `480px` when `virtualized` is true).
   */
  maxHeight?: number | string;
  /**
   * Zero-boilerplate shortcut: renders `DataTableSearch` in the auto-generated toolbar. Pass `true` for global search, or a column ID string to filter that column.
   * @default false
   */
  searchable?: boolean | string;
  /**
   * Placeholder override for the auto-generated search input when `searchable` is enabled.
   */
  searchPlaceholder?: string;
  /**
   * Zero-boilerplate shortcut: renders `DataTableViewOptions` in the auto-generated toolbar.
   * @default false
   */
  showViewOptions?: boolean;
  /**
   * Available page size choices for `DataTablePagination`.
   * @default [10, 20, 50, 100]
   */
  pageSizeOptions?: readonly number[];
  /**
   * Extra toolbar content rendered on the right side in zero-boilerplate mode.
   */
  toolbar?: ReactNode;
  /**
   * Zero-boilerplate shortcut: renders `DataTableSelectionBar` with custom bulk actions when rows are selected.
   */
  selectionActions?: (selectedRows: DataTableRow<TData>[]) => ReactNode;
  /**
   * Custom empty state element displayed when the table has zero rows.
   */
  empty?: ReactNode;
  /**
   * Detail panel renderer shown directly below an expanded row (`row.getIsExpanded()`).
   */
  renderSubComponent?: (props: { row: DataTableRow<TData> }) => ReactNode;
  /**
   * Row click handler. Automatically ignores clicks originating from interactive descendants (`button`, `a`, `input`, `[role="checkbox"]`).
   */
  onRowClick?: (row: DataTableRow<TData>, event: MouseEvent<HTMLTableRowElement>) => void;
  /**
   * Optional per-row class name resolver.
   */
  getRowClassName?: (row: DataTableRow<TData>) => string | undefined;
  /**
   * Locale for the built-in text and accessible labels. Defaults to the page locale.
   */
  locale?: DataTableLocale;
  /**
   * Optional overrides for individual labels in the selected language.
   */
  labels?: Partial<DataTableLabels>;
  /**
   * Escape hatch to forward any additional TanStack Table v9 `useTable` options.
   */
  tableOptions?: Partial<
    Omit<TableOptions<DataTableFeatures, TData>, "columns" | "data" | "features" | "state">
  >;
  /**
   * Composable children (`DataTableToolbar`, `DataTableSelectionBar`, `DataTableContent`, `DataTablePagination`, etc.). Omit for zero-boilerplate rendering.
   */
  children?: ReactNode;
  /**
   * Custom class name for the root `DataTable` container.
   */
  className?: string;
}

export type DataTableProps<TData extends RowData = RowData> = Omit<
  ComponentPropsWithoutRef<"div">,
  keyof DataTableOwnProps<TData>
> &
  DataTableOwnProps<TData>;
