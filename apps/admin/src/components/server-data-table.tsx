import {
  type ColumnPinningState,
  type DataTableColumnDefList,
  DataTableContent,
  type DataTableDensity,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/blocks/data-table";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";

import type { TableSearchTableState } from "../lib/table-search";
import { usePageBounds } from "../lib/use-page-bounds";
import { AdminDataTable } from "./admin-data-table";
import { QueryErrorAlert } from "./query-error-alert";

const EMPTY_ROWS: never[] = [];

export interface AdminPageProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * Standard dashboard page shell providing consistent full-width layout rhythm and header chrome.
 */
export function AdminPage({ title, description, actions, className, children }: AdminPageProps) {
  return (
    <div className={cn("mx-auto w-full space-y-5 py-6", className)}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </div>
  );
}

export interface ServerDataTableProps<TData extends object> {
  columns: DataTableColumnDefList<TData>;
  data: readonly TData[] | undefined;
  total: number | undefined;
  loading: boolean;
  isError: boolean;
  errorMessage: string;
  onRetry: () => void;
  tableState: TableSearchTableState;
  getRowId?: (row: TData) => string;
  defaultColumnPinning?: ColumnPinningState;
  defaultDensity?: DataTableDensity;
  preferenceKey?: string;
  persistPreferences?: boolean;
  enableColumnResizing?: boolean;
  enableSorting?: boolean;
  /** Replaces the default search + filters + view options toolbar when full custom control is needed. */
  toolbar?: ReactNode;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  filters?: ReactNode;
  toolbarActions?: ReactNode;
  showViewOptions?: boolean;
  pageSizeOptions?: number[];
  className?: string;
}

/**
 * Composable server-paginated `DataTable` shell enforcing:
 * - Stable empty array fallback (avoiding unnecessary table re-renders)
 * - Mandatory `<QueryErrorAlert>` rendering on query failure
 * - Strict `manualFiltering`, `manualPagination`, `manualSorting`, and `enableMultiSort={false}`
 */
export function ServerDataTable<TData extends object>({
  columns,
  data,
  total,
  loading,
  isError,
  errorMessage,
  onRetry,
  tableState: { onPageOverflow, ...tableState },
  getRowId,
  defaultColumnPinning,
  defaultDensity,
  persistPreferences,
  preferenceKey,
  enableColumnResizing = true,
  enableSorting = true,
  toolbar,
  searchPlaceholder,
  searchAriaLabel,
  filters,
  toolbarActions,
  showViewOptions = true,
  pageSizeOptions,
  className,
}: ServerDataTableProps<TData>) {
  const { pageIndex, pageSize } = tableState.pagination;
  const { correcting } = usePageBounds(
    pageIndex + 1,
    pageSize,
    loading || isError ? undefined : total,
    onPageOverflow,
  );
  return (
    <div className={cn("min-w-0 space-y-3", className)}>
      {isError ? <QueryErrorAlert message={errorMessage} onRetry={onRetry} /> : null}

      <AdminDataTable
        {...tableState}
        columns={columns}
        data={data ?? EMPTY_ROWS}
        defaultColumnPinning={defaultColumnPinning}
        defaultViewState={defaultDensity && { density: defaultDensity }}
        enableColumnResizing={enableColumnResizing}
        enableMultiSort={false}
        enablePagination
        enableSorting={enableSorting}
        getRowId={getRowId}
        loading={loading || correcting}
        manualFiltering
        manualPagination
        manualSorting
        persistPreferences={persistPreferences}
        preferenceKey={preferenceKey}
        rowCount={total ?? 0}
      >
        <DataTableToolbar>
          {toolbar ?? (
            <>
              <div className="flex flex-1 flex-wrap items-center gap-2">
                {searchPlaceholder ? (
                  <DataTableSearch
                    aria-label={searchAriaLabel ?? searchPlaceholder}
                    placeholder={searchPlaceholder}
                  />
                ) : null}
                {filters}
              </div>
              <div className="flex items-center gap-2">
                {toolbarActions}
                {showViewOptions ? <DataTableViewOptions /> : null}
              </div>
            </>
          )}
        </DataTableToolbar>

        <DataTableContent />
        <DataTablePagination
          pageSizeOptions={pageSizeOptions}
          showSummary={!loading && !correcting}
        />
      </AdminDataTable>
    </div>
  );
}
