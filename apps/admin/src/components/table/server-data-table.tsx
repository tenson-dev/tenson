import {
  type ColumnPinningState,
  createSelectionColumn,
  DataTable,
  type DataTableColumnDefList,
  DataTableContent,
  type DataTableDensity,
  DataTablePagination,
  type DataTableProps,
  DataTableSearch,
  DataTableSelectionBar,
  DataTableToolbar,
  DataTableViewOptions,
  functionalUpdate,
  type OnChangeFn,
  type RowSelectionState,
} from "@tenson/ui/blocks/data-table";
import { cn } from "@tenson/ui/lib/utils";
import {
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";

import { usePageBounds } from "../../lib/hooks/use-page-bounds";
import type { TableSearchTableState } from "../../lib/table/table-search";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { AdminTableScope, type AdminTableViewProps } from "./admin-data-table";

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

export interface ServerTableSelection<TData> {
  selectedRows: readonly TData[];
  clearSelection: () => void;
}

export interface ServerTableSelectionHandle {
  removeRow: (id: string) => void;
}

interface SelectionOptions<TData> {
  ref?: Ref<ServerTableSelectionHandle>;
  canSelect?: (row: TData) => boolean;
  selectRowLabel?: (row: TData) => string;
  onSelectedRowIdsChange?: (ids: string[]) => void;
  actions: (selection: ServerTableSelection<TData>) => ReactNode;
}

export type ServerDataTableProps<TData extends object> = {
  columns: DataTableColumnDefList<TData>;
  data: readonly TData[] | undefined;
  total: number | undefined;
  loading: boolean;
  isError: boolean;
  errorMessage: string;
  onRetry: () => void;
  tableState: TableSearchTableState;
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
  empty?: ReactNode;
  onRowClick?: DataTableProps<TData>["onRowClick"];
  className?: string;
} & (
  | { selection?: undefined; getRowId?: (row: TData) => string }
  | { selection: SelectionOptions<TData> | undefined; getRowId: (row: TData) => string }
);

function useServerTableSelection<TData extends object>(props: ServerDataTableProps<TData>) {
  const { selection, getRowId, data, columns, tableState } = props;
  const filterKey = selection && tableState.filterKey;
  const [state, setState] = useState(() => ({ filterKey, rows: new Map<string, TData>() }));
  const { rows } = state;

  // 单行写入后查询可能先刷新，删除或移出筛选的行已无法从本页行模型取得。
  useImperativeHandle(
    selection?.ref,
    () => ({
      removeRow(id) {
        setState((current) => {
          if (!current.rows.has(id)) return current;
          const next = new Map(current.rows);
          next.delete(id);
          return { ...current, rows: next };
        });
      },
    }),
    [],
  );

  // 在渲染批量操作前同步筛选范围和本页的最新数据，避免重挂载表格导致搜索框丢失焦点。
  if (filterKey !== state.filterKey) {
    setState({ filterKey, rows: new Map() });
  } else if (selection && rows.size && data) {
    let refreshed: Map<string, TData> | undefined;
    for (const row of data) {
      const id = getRowId(row);
      if (!rows.has(id)) continue;
      if (selection.canSelect && !selection.canSelect(row)) {
        (refreshed ??= new Map(rows)).delete(id);
      } else if (rows.get(id) !== row) {
        (refreshed ??= new Map(rows)).set(id, row);
      }
    }
    if (refreshed) setState({ filterKey, rows: refreshed });
  }

  const selectedIdsKey = selection ? [...rows.keys()].sort().join("\0") : "";
  const onSelectedRowIdsChangeRef = useRef(selection?.onSelectedRowIdsChange);
  useEffect(() => {
    onSelectedRowIdsChangeRef.current = selection?.onSelectedRowIdsChange;
  }, [selection?.onSelectedRowIdsChange]);
  useEffect(() => {
    onSelectedRowIdsChangeRef.current?.(selectedIdsKey ? selectedIdsKey.split("\0") : []);
  }, [selectedIdsKey]);

  const rowSelection = useMemo<RowSelectionState>(
    () => Object.fromEntries(Array.from(rows.keys(), (id) => [id, true])),
    [rows],
  );
  const selectableColumns = useMemo(
    () =>
      selection
        ? [createSelectionColumn<TData>({ selectRowLabel: selection.selectRowLabel }), ...columns]
        : columns,
    [columns, selection],
  );
  if (!selection) return { columns };

  const onRowSelectionChange: OnChangeFn<RowSelectionState> = (update) => {
    const ids = functionalUpdate(update, rowSelection);
    // TanStack 的行模型只包含已加载页。保留其他页的业务数据，以便按状态计算操作人数。
    const next = new Map(rows);
    for (const id of rows.keys()) {
      if (ids[id] !== true) next.delete(id);
    }
    for (const row of data ?? EMPTY_ROWS) {
      const id = getRowId(row);
      if (ids[id] === true && (selection.canSelect?.(row) ?? true)) next.set(id, row);
    }
    setState({ filterKey, rows: next });
  };

  return {
    columns: selectableColumns,
    rowSelection,
    onRowSelectionChange,
    actions: rows.size
      ? selection.actions({
          selectedRows: [...rows.values()],
          clearSelection: () => setState({ filterKey, rows: new Map() }),
        })
      : null,
  };
}

/**
 * Composable server-paginated `DataTable` shell enforcing:
 * - Stable empty array fallback (avoiding unnecessary table re-renders)
 * - Mandatory `<QueryErrorAlert>` rendering on query failure
 * - Strict `manualFiltering`, `manualPagination`, `manualSorting`, and `enableMultiSort={false}`
 */
export function ServerDataTable<TData extends object>(props: ServerDataTableProps<TData>) {
  return (
    <AdminTableScope
      persistPreferences={props.persistPreferences}
      preferenceKey={props.preferenceKey}
    >
      {(view) => <ServerTableBody props={props} view={view} />}
    </AdminTableScope>
  );
}

function ServerTableBody<TData extends object>({
  props,
  view,
}: {
  props: ServerDataTableProps<TData>;
  view: AdminTableViewProps;
}) {
  const { actions, ...selectionState } = useServerTableSelection(props);
  const {
    data,
    total,
    loading,
    isError,
    errorMessage,
    onRetry,
    tableState: { filterKey: _filterKey, onPageOverflow, ...tableState },
    getRowId,
    selection,
    defaultColumnPinning,
    defaultDensity,
    enableColumnResizing = true,
    enableSorting = true,
    toolbar,
    searchPlaceholder,
    searchAriaLabel,
    filters,
    toolbarActions,
    showViewOptions = true,
    pageSizeOptions,
    empty,
    onRowClick,
    className,
  } = props;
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

      <DataTable<TData>
        {...tableState}
        {...view}
        {...selectionState}
        data={data ?? EMPTY_ROWS}
        defaultColumnPinning={defaultColumnPinning}
        defaultViewState={defaultDensity && { density: defaultDensity }}
        enableColumnResizing={enableColumnResizing}
        enableMultiSort={false}
        enablePagination
        enableRowSelection={selection && ((row) => selection.canSelect?.(row.original) ?? true)}
        enableSorting={enableSorting}
        getRowId={getRowId}
        loading={loading || correcting}
        manualFiltering
        manualPagination
        manualSorting
        onRowClick={onRowClick}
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

        {selection ? <DataTableSelectionBar>{actions}</DataTableSelectionBar> : null}
        {(!isError || Boolean(data?.length)) && (
          <>
            <DataTableContent empty={empty} />
            <DataTablePagination
              pageSizeOptions={pageSizeOptions}
              showSummary={!loading && !correcting}
            />
          </>
        )}
      </DataTable>
    </div>
  );
}
