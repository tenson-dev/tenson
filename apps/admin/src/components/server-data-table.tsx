import { useMatch, useRouter } from "@tanstack/react-router";
import { functionalUpdate } from "@tanstack/react-table";
import {
  type ColumnPinningState,
  DataTable,
  type DataTableColumnDefList,
  DataTableContent,
  type DataTableDensity,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/blocks/data-table";
import { useUiLocale } from "@workspace/ui/lib/locale";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";

import type { DashboardSession } from "../lib/auth-bootstrap";
import type { TableSearchTableState } from "../lib/table-search";
import {
  getTableViewPreferenceStorageKey,
  TABLE_VIEW_COLUMN_SIZING_DEFAULTS,
} from "../lib/table-view-preferences";
import {
  PersistTableViewPreferences,
  useTableViewPreferences,
} from "../lib/use-table-view-preferences";
import { QueryErrorAlert } from "./query-error-alert";

const EMPTY_ROWS: never[] = [];
const TABLE_OPTIONS = { defaultColumn: TABLE_VIEW_COLUMN_SIZING_DEFAULTS };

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
export function ServerDataTable<TData extends object>(props: ServerDataTableProps<TData>) {
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  return router ? <RoutedServerDataTable {...props} /> : renderTableForScope(props, "/");
}

function RoutedServerDataTable<TData extends object>(props: ServerDataTableProps<TData>) {
  const pathname = useMatch({
    strict: false,
    select: (match) => match.pathname,
  });
  const session = useMatch({
    from: "/_dashboard",
    select: (match) => match.context.session,
    shouldThrow: false,
  });
  return renderTableForScope(props, pathname, session);
}

function renderTableForScope<TData extends object>(
  props: ServerDataTableProps<TData>,
  pathname: string,
  session?: DashboardSession,
) {
  const tableKey = props.preferenceKey ?? pathname;
  const storageKey = getTableViewPreferenceStorageKey(tableKey, session, props.persistPreferences);
  // Discard the previous view before reading another User, table, or Impersonation scope.
  const scopeKey = JSON.stringify([
    storageKey,
    tableKey,
    session?.userId,
    session?.impersonatedBy != null ? session.sessionId : null,
  ]);
  return <ServerDataTableView {...props} key={scopeKey} storageKey={storageKey} />;
}

function ServerDataTableView<TData extends object>({
  columns,
  data,
  total,
  loading,
  isError,
  errorMessage,
  onRetry,
  tableState,
  getRowId,
  defaultColumnPinning,
  defaultDensity = "default",
  storageKey,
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
}: ServerDataTableProps<TData> & { storageKey: string | null }) {
  const locale = useUiLocale();
  const rows = (data ?? EMPTY_ROWS) as TData[];
  const { preferences, resetPreferences, state, updatePreferences } = useTableViewPreferences(
    storageKey,
    columns,
    defaultDensity,
  );

  return (
    <div className={cn("min-w-0 space-y-3", className)}>
      {isError ? <QueryErrorAlert message={errorMessage} onRetry={onRetry} /> : null}

      <DataTable
        locale={locale}
        columnOrder={preferences.columnOrder}
        columnSizing={preferences.columnSizing}
        columnVisibility={preferences.columnVisibility}
        columns={columns}
        data={rows}
        defaultColumnPinning={defaultColumnPinning}
        defaultDensity={defaultDensity}
        density={preferences.density}
        enableColumnResizing={enableColumnResizing}
        enableMultiSort={false}
        enablePagination
        enableSorting={enableSorting}
        getRowId={getRowId}
        loading={loading}
        manualFiltering
        manualPagination
        manualSorting
        onColumnOrderChange={(updater) => {
          updatePreferences((current) => ({
            ...current,
            columnOrder: functionalUpdate(updater, current.columnOrder),
          }));
        }}
        onColumnSizingChange={(updater) => {
          updatePreferences((current) => ({
            ...current,
            // A far-left drag may round to zero before TanStack applies the column minimum.
            columnSizing: Object.fromEntries(
              Object.entries(functionalUpdate(updater, current.columnSizing)).map(([id, width]) => [
                id,
                Math.max(0.01, width),
              ]),
            ),
          }));
        }}
        onColumnVisibilityChange={(updater) => {
          updatePreferences((current) => ({
            ...current,
            columnVisibility: functionalUpdate(updater, current.columnVisibility),
          }));
        }}
        onDensityChange={(density) => {
          updatePreferences((current) => ({ ...current, density }));
        }}
        onResetView={resetPreferences}
        rowCount={total ?? 0}
        tableOptions={TABLE_OPTIONS}
        {...tableState}
      >
        {storageKey === null ? null : (
          <PersistTableViewPreferences
            preferences={preferences}
            state={state}
            storageKey={storageKey}
          />
        )}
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
        <DataTablePagination pageSizeOptions={pageSizeOptions} />
      </DataTable>
    </div>
  );
}
