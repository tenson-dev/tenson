"use client";

import type { RowData } from "@tanstack/react-table";
import { createContext, createElement, useContext } from "react";
import type { MouseEvent, ReactNode, RefCallback } from "react";

import type { DataTableInstance, DataTableRow } from "./features";
import type { DataTableLabels } from "./labels";
import type { DataTableDensity } from "./types";

export interface DataTableContextValue<TData extends RowData = RowData> {
  table: DataTableInstance<TData>;
  registerActionContent?: RefCallback<HTMLElement>;
  density: DataTableDensity;
  defaultDensity: DataTableDensity;
  setDensity: (density: DataTableDensity) => void;
  resetView: () => void;
  striped: boolean;
  bordered: boolean;
  stickyHeader: boolean;
  loading: boolean;
  virtualized: boolean;
  estimateRowHeight: number;
  overscan: number;
  maxHeight?: number | string;
  enablePagination: boolean;
  enableColumnResizing: boolean;
  pageSizeOptions: readonly number[];
  locale: string;
  labels: DataTableLabels;
  empty?: ReactNode;
  renderSubComponent?: (props: { row: DataTableRow<TData> }) => ReactNode;
  onRowClick?: (row: DataTableRow<TData>, event: MouseEvent<HTMLTableRowElement>) => void;
  getRowClassName?: (row: DataTableRow<TData>) => string | undefined;
}

const DataTableContext = createContext<DataTableContextValue<RowData> | null>(null);

export const DataTableProvider = <TData extends RowData>({
  children,
  value,
}: {
  value: DataTableContextValue<TData>;
  children: ReactNode;
}) =>
  createElement(
    DataTableContext.Provider,
    { value: value as unknown as DataTableContextValue<RowData> },
    children,
  );

/**
 * Reads the active `DataTable` context if present, returning `null` when used
 * standalone (e.g. `DataTableRowActions` inside a plain `<Table>`).
 */
export const useOptionalDataTable = <
  TData extends RowData = RowData,
>(): DataTableContextValue<TData> | null =>
  useContext(DataTableContext) as unknown as DataTableContextValue<TData> | null;

/**
 * Reads the active `DataTable` context (including the TanStack Table v9 `table`
 * instance, visual configuration, and resolved localization labels).
 */
export const useDataTable = <TData extends RowData = RowData>(): DataTableContextValue<TData> => {
  const ctx = useContext(DataTableContext);
  if (!ctx) {
    throw new Error("useDataTable must be used within a <DataTable> component.");
  }
  return ctx as unknown as DataTableContextValue<TData>;
};
