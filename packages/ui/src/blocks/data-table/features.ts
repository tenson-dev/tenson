import {
  columnFacetingFeature,
  columnFilteringFeature,
  columnOrderingFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  constructFilterFn,
  createColumnHelper,
  createExpandedRowModel,
  createFacetedRowModel,
  createFacetedUniqueValues,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_arrHas,
  filterFn_arrIncludes,
  filterFn_arrIncludesAll,
  filterFn_arrIncludesSome,
  filterFn_between,
  filterFn_betweenInclusive,
  filterFn_empty,
  filterFn_endsWith,
  filterFn_equals,
  filterFn_equalsString,
  filterFn_equalsStringSensitive,
  filterFn_inDateRange,
  filterFn_inNumberRange,
  filterFn_includesString,
  filterFn_includesStringSensitive,
  filterFn_notEmpty,
  filterFn_startsWith,
  filterFn_weakEquals,
  globalFilteringFeature,
  metaHelper,
  rowExpandingFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_alphanumericCaseSensitive,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  sortFn_textCaseSensitive,
  tableFeatures,
} from "@tanstack/react-table";
import type {
  Cell,
  CellData,
  Column,
  ColumnDef,
  ColumnHelper,
  Header,
  HeaderGroup,
  ReactTable,
  Row,
  RowData,
} from "@tanstack/react-table";

import type { DataTableLabels } from "./labels";

/**
 * Per-column visual & display metadata attached via `columnDef.meta`.
 * Scoped locally to `dataTableFeatures` using TanStack Table v9's `metaHelper`.
 */
export interface DataTableColumnMeta {
  /**
   * Horizontal text alignment for both the header and body cells of this column.
   * @default "left"
   */
  align?: "left" | "center" | "right";
  /**
   * Additional class name applied to this column's header cell (`<th>`).
   */
  headerClassName?: string;
  /**
   * Additional class name applied to this column's body cells (`<td>`).
   */
  cellClassName?: string;
  /** Provide an accessible name when the cell contains only a control. */
  getCellAriaLabel?: (value: unknown) => string | undefined;
  /**
   * Friendly label shown in the column visibility menu (`DataTableViewOptions`).
   */
  label?: string | ((labels: DataTableLabels) => string);
  /** A tool column that stays anchored even when it can be hidden. */
  toolColumn?: boolean;
}

export function isDataTableToolColumn(meta?: DataTableColumnMeta): boolean {
  return meta?.toolColumn === true;
}

// Single selection stores a string and multiple selection stores an array. Keep that
// public filter state intact and normalize only for local row matching.
function resolveFacetSelection(value: unknown) {
  if (typeof value === "string" && value.length > 0) return new Set([value]);
  return Array.isArray(value) ? new Set(value.map(String)) : null;
}

export const filterFn_inArray = constructFilterFn({
  autoRemove: (filterValue: unknown) => !resolveFacetSelection(filterValue)?.size,
  resolveFilterValue: resolveFacetSelection,
  filter: (dataValue: unknown, filterValue: unknown) => {
    const allowed =
      filterValue instanceof Set
        ? (filterValue as Set<string>)
        : resolveFacetSelection(filterValue);
    if (!allowed || allowed.size === 0) {
      return true;
    }
    if (Array.isArray(dataValue)) {
      return dataValue.some((item) => allowed.has(String(item)));
    }
    if (dataValue === null || dataValue === undefined) {
      return false;
    }
    // oxlint-disable-next-line typescript/no-base-to-string -- Facet option IDs are matched against the cell's string representation.
    return allowed.has(String(dataValue));
  },
});

/**
 * Static TanStack Table v9 feature bundle powering the shared `DataTable`.
 */
export const dataTableFeatures = tableFeatures({
  columnFacetingFeature,
  columnFilteringFeature,
  columnMeta: metaHelper<DataTableColumnMeta>(),
  columnOrderingFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  expandedRowModel: createExpandedRowModel(),
  facetedRowModel: createFacetedRowModel(),
  facetedUniqueValues: createFacetedUniqueValues(),
  filterFns: {
    arrHas: filterFn_arrHas,
    arrIncludes: filterFn_arrIncludes,
    arrIncludesAll: filterFn_arrIncludesAll,
    arrIncludesSome: filterFn_arrIncludesSome,
    between: filterFn_between,
    betweenInclusive: filterFn_betweenInclusive,
    empty: filterFn_empty,
    endsWith: filterFn_endsWith,
    equals: filterFn_equals,
    equalsString: filterFn_equalsString,
    equalsStringSensitive: filterFn_equalsStringSensitive,
    inDateRange: filterFn_inDateRange,
    inNumberRange: filterFn_inNumberRange,
    includesString: filterFn_includesString,
    includesStringSensitive: filterFn_includesStringSensitive,
    notEmpty: filterFn_notEmpty,
    startsWith: filterFn_startsWith,
    weakEquals: filterFn_weakEquals,
    inArray: filterFn_inArray,
  },
  filteredRowModel: createFilteredRowModel(),
  globalFilteringFeature,
  paginatedRowModel: createPaginatedRowModel(),
  rowExpandingFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    alphanumericCaseSensitive: sortFn_alphanumericCaseSensitive,
    basic: sortFn_basic,
    datetime: sortFn_datetime,
    text: sortFn_text,
    textCaseSensitive: sortFn_textCaseSensitive,
  },
  sortedRowModel: createSortedRowModel(),
});

export type DataTableFeatures = typeof dataTableFeatures;

export type DataTableColumnDef<
  TData extends RowData,
  TValue extends CellData = unknown,
> = ColumnDef<DataTableFeatures, TData, TValue>;

export type DataTableColumnDefList<TData extends RowData> = readonly ColumnDef<
  DataTableFeatures,
  TData,
  // oxlint-disable-next-line typescript/no-explicit-any -- Heterogeneous column arrays require variance-erased TValue matching TanStack's ColumnDef<..., any>
  any
>[];

export type DataTableInstance<TData extends RowData> = ReactTable<DataTableFeatures, TData>;

export type DataTableRow<TData extends RowData> = Row<DataTableFeatures, TData>;

export type DataTableColumn<TData extends RowData, TValue extends CellData = unknown> = Column<
  DataTableFeatures,
  TData,
  TValue
>;

export type DataTableHeader<TData extends RowData, TValue extends CellData = unknown> = Header<
  DataTableFeatures,
  TData,
  TValue
>;

export type DataTableHeaderGroup<TData extends RowData> = HeaderGroup<DataTableFeatures, TData>;

export type DataTableCell<TData extends RowData, TValue extends CellData = unknown> = Cell<
  DataTableFeatures,
  TData,
  TValue
>;

/**
 * Creates a strongly-typed TanStack Table v9 column helper pre-bound to
 * `DataTableFeatures` (including `DataTableColumnMeta` and `inArray` filter).
 */
export const createDataTableColumnHelper = <TData extends RowData>(): ColumnHelper<
  DataTableFeatures,
  TData
> => createColumnHelper<DataTableFeatures, TData>();

export const getDataTableColumnLabel = <TData extends RowData, TValue extends CellData>(
  column: DataTableColumn<TData, TValue>,
  labels: DataTableLabels,
): string => {
  const { header, meta } = column.columnDef;
  const label = typeof meta?.label === "function" ? meta.label(labels) : meta?.label;
  return label ?? (typeof header === "string" ? header : column.id);
};
