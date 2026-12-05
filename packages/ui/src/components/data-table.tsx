import {
  type ColumnDef,
  type ColumnPinningState,
  flexRender,
  getCoreRowModel,
  type OnChangeFn,
  type RowSelectionState,
  type SortingState,
  useReactTable,
  type VisibilityState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "cn";
import * as React from "react";

import { Button } from "./button";

export interface DataTablePagination {
  page: number;
  pageSize: number;
  total: number;
}

export interface DataTableProps<TData> {
  data: TData[];
  columns: ColumnDef<TData, unknown>[];
  getRowId?: (originalRow: TData, index: number) => string;
  loading?: boolean;
  emptyText?: string;
  pagination?: DataTablePagination;
  onPaginationChange?: (next: { page: number; pageSize: number }) => void;
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  enableRowSelection?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  initialColumnPinning?: ColumnPinningState;
  initialColumnVisibility?: VisibilityState;
  enableVirtualization?: boolean;
  estimatedRowHeight?: number;
  maxBodyHeight?: number;
  toolbar?: React.ReactNode;
  bulkActions?: (selectedRows: TData[], clearSelection: () => void) => React.ReactNode;
  className?: string;
}

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export function DataTable<TData>({
  data,
  columns,
  getRowId,
  loading = false,
  emptyText = "暂无数据",
  pagination,
  onPaginationChange,
  sorting,
  onSortingChange,
  enableRowSelection = false,
  rowSelection: controlledRowSelection,
  onRowSelectionChange,
  initialColumnPinning,
  initialColumnVisibility,
  enableVirtualization = false,
  estimatedRowHeight = 46,
  maxBodyHeight = 520,
  toolbar,
  bulkActions,
  className,
}: DataTableProps<TData>) {
  const [internalVisibility, setInternalVisibility] = React.useState<VisibilityState>(
    () => initialColumnVisibility ?? {},
  );
  const [internalPinning, setInternalPinning] = React.useState<ColumnPinningState>(
    () => initialColumnPinning ?? { left: [], right: [] },
  );
  const [internalRowSelection, setInternalRowSelection] = React.useState<RowSelectionState>({});
  const [columnMenuOpen, setColumnMenuOpen] = React.useState(false);

  const rowSelection = controlledRowSelection ?? internalRowSelection;
  const handleRowSelectionChange: OnChangeFn<RowSelectionState> = (updater) => {
    if (onRowSelectionChange) {
      onRowSelectionChange(updater);
    } else {
      setInternalRowSelection(updater);
    }
  };

  const mergedColumns = React.useMemo<ColumnDef<TData, unknown>[]>(() => {
    if (!enableRowSelection) return columns;
    const selectColumn: ColumnDef<TData, unknown> = {
      id: "_select",
      size: 44,
      enableHiding: false,
      enableSorting: false,
      header: ({ table }) => (
        <input
          aria-label="全选当前页"
          checked={table.getIsAllRowsSelected()}
          className="size-4 rounded border-input accent-primary"
          onChange={table.getToggleAllRowsSelectedHandler()}
          type="checkbox"
        />
      ),
      cell: ({ row }) => (
        <input
          aria-label="选择当前行"
          checked={row.getIsSelected()}
          className="size-4 rounded border-input accent-primary"
          disabled={!row.getCanSelect()}
          onChange={row.getToggleSelectedHandler()}
          type="checkbox"
        />
      ),
    };
    return [selectColumn, ...columns];
  }, [columns, enableRowSelection]);

  // oxlint-disable-next-line react/incompatible-library
  const table = useReactTable({
    data,
    columns: mergedColumns,
    ...(getRowId ? { getRowId } : {}),
    state: {
      columnVisibility: internalVisibility,
      columnPinning: internalPinning,
      rowSelection,
      ...(sorting ? { sorting } : {}),
    },
    enableRowSelection,
    manualPagination: Boolean(pagination),
    manualSorting: Boolean(onSortingChange),
    onColumnVisibilityChange: setInternalVisibility,
    onColumnPinningChange: setInternalPinning,
    onRowSelectionChange: handleRowSelectionChange,
    ...(onSortingChange ? { onSortingChange } : {}),
    getCoreRowModel: getCoreRowModel(),
  });

  const rows = table.getRowModel().rows;
  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null);
  const shouldVirtualize = enableVirtualization || rows.length > 100;

  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: 8,
  });

  const selectedRows = table.getSelectedRowModel().rows.map((r) => r.original);
  const clearSelection = () => {
    table.resetRowSelection();
  };

  const totalPages = pagination
    ? Math.max(1, Math.ceil(pagination.total / Math.max(1, pagination.pageSize)))
    : 1;

  const hideableColumns = table.getAllLeafColumns().filter((col) => col.getCanHide());

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {toolbar}
          {enableRowSelection && selectedRows.length > 0 ? (
            <div className="flex items-center gap-2 rounded-lg border bg-muted/50 px-2.5 py-1 text-xs">
              <span>已选 {selectedRows.length} 项</span>
              {bulkActions ? bulkActions(selectedRows, clearSelection) : null}
              <Button onClick={clearSelection} size="xs" variant="ghost">
                取消选择
              </Button>
            </div>
          ) : null}
        </div>

        {hideableColumns.length > 0 ? (
          <div className="relative">
            <Button
              onClick={() => setColumnMenuOpen((prev) => !prev)}
              size="sm"
              type="button"
              variant="outline"
            >
              列显示
            </Button>
            {columnMenuOpen ? (
              <div className="absolute right-0 z-20 mt-1.5 w-48 rounded-lg border bg-popover p-2 shadow-md">
                <div className="mb-1.5 px-1.5 text-xs font-medium text-muted-foreground">
                  切换可见列
                </div>
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {hideableColumns.map((column) => {
                    const label =
                      typeof column.columnDef.header === "string"
                        ? column.columnDef.header
                        : column.id;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted"
                        key={column.id}
                      >
                        <input
                          checked={column.getIsVisible()}
                          className="size-3.5 accent-primary"
                          onChange={column.getToggleVisibilityHandler()}
                          type="checkbox"
                        />
                        <span className="truncate">{label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div
        className="overflow-auto rounded-xl border bg-card"
        ref={scrollContainerRef}
        style={shouldVirtualize ? { maxHeight: `${maxBodyHeight}px` } : undefined}
      >
        <table className="w-full border-collapse text-left text-sm">
          <thead className="sticky top-0 z-10 border-b bg-muted/60 text-xs font-medium text-muted-foreground backdrop-blur-xs">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const pinned = header.column.getIsPinned();
                  const canSort = header.column.getCanSort() && Boolean(onSortingChange);
                  const sortDir = header.column.getIsSorted();
                  return (
                    <th
                      className={cn(
                        "px-3.5 py-2.5 whitespace-nowrap",
                        pinned ? "sticky z-20 bg-muted/95" : "",
                        canSort ? "cursor-pointer select-none hover:text-foreground" : "",
                      )}
                      key={header.id}
                      onClick={canSort ? header.column.getToggleSortingHandler() : undefined}
                      style={{
                        width: header.getSize() !== 150 ? header.getSize() : undefined,
                        left: pinned === "left" ? `${header.column.getStart("left")}px` : undefined,
                        right:
                          pinned === "right" ? `${header.column.getAfter("right")}px` : undefined,
                      }}
                    >
                      <div className="inline-flex items-center gap-1">
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                        {sortDir === "asc" ? (
                          <span>↑</span>
                        ) : sortDir === "desc" ? (
                          <span>↓</span>
                        ) : null}
                      </div>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-border">
            {loading ? (
              <tr>
                <td
                  className="px-4 py-10 text-center text-sm text-muted-foreground"
                  colSpan={table.getVisibleLeafColumns().length}
                >
                  正在加载数据...
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td
                  className="px-4 py-10 text-center text-sm text-muted-foreground"
                  colSpan={table.getVisibleLeafColumns().length}
                >
                  {emptyText}
                </td>
              </tr>
            ) : shouldVirtualize ? (
              (() => {
                const virtualItems = rowVirtualizer.getVirtualItems();
                const paddingTop = virtualItems.length > 0 ? (virtualItems[0]?.start ?? 0) : 0;
                const paddingBottom =
                  virtualItems.length > 0
                    ? rowVirtualizer.getTotalSize() -
                      (virtualItems[virtualItems.length - 1]?.end ?? 0)
                    : 0;
                const colSpan = table.getVisibleLeafColumns().length;

                return (
                  <>
                    {paddingTop > 0 ? (
                      <tr aria-hidden="true">
                        <td colSpan={colSpan} style={{ height: `${paddingTop}px` }}>
                          &nbsp;
                        </td>
                      </tr>
                    ) : null}
                    {virtualItems.map((virtualRow) => {
                      const row = rows[virtualRow.index]!;
                      return (
                        <tr
                          className={cn(
                            "transition-colors hover:bg-muted/40",
                            row.getIsSelected() ? "bg-primary/5" : "",
                          )}
                          data-index={virtualRow.index}
                          key={row.id}
                        >
                          {row.getVisibleCells().map((cell) => {
                            const pinned = cell.column.getIsPinned();
                            return (
                              <td
                                className={cn(
                                  "px-3.5 py-2.5 align-middle",
                                  pinned ? "sticky z-10 bg-card" : "",
                                )}
                                key={cell.id}
                                style={{
                                  left:
                                    pinned === "left"
                                      ? `${cell.column.getStart("left")}px`
                                      : undefined,
                                  right:
                                    pinned === "right"
                                      ? `${cell.column.getAfter("right")}px`
                                      : undefined,
                                }}
                              >
                                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                    {paddingBottom > 0 ? (
                      <tr aria-hidden="true">
                        <td colSpan={colSpan} style={{ height: `${paddingBottom}px` }}>
                          &nbsp;
                        </td>
                      </tr>
                    ) : null}
                  </>
                );
              })()
            ) : (
              rows.map((row) => (
                <tr
                  className={cn(
                    "transition-colors hover:bg-muted/40",
                    row.getIsSelected() ? "bg-primary/5" : "",
                  )}
                  key={row.id}
                >
                  {row.getVisibleCells().map((cell) => {
                    const pinned = cell.column.getIsPinned();
                    return (
                      <td
                        className={cn(
                          "px-3.5 py-2.5 align-middle",
                          pinned ? "sticky z-10 bg-card" : "",
                        )}
                        key={cell.id}
                        style={{
                          left: pinned === "left" ? `${cell.column.getStart("left")}px` : undefined,
                          right:
                            pinned === "right" ? `${cell.column.getAfter("right")}px` : undefined,
                        }}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pagination && onPaginationChange ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <div>
            共 <span className="font-medium text-foreground">{pagination.total}</span> 条记录
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5">
              <span>每页</span>
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                onChange={(event) => {
                  onPaginationChange({
                    page: 1,
                    pageSize: Number(event.target.value),
                  });
                }}
                value={pagination.pageSize}
              >
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size} 条
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={pagination.page <= 1}
              onClick={() =>
                onPaginationChange({ page: pagination.page - 1, pageSize: pagination.pageSize })
              }
              size="xs"
              type="button"
              variant="outline"
            >
              上一页
            </Button>
            <span>
              第 {pagination.page} / {totalPages} 页
            </span>
            <Button
              disabled={pagination.page >= totalPages}
              onClick={() =>
                onPaginationChange({ page: pagination.page + 1, pageSize: pagination.pageSize })
              }
              size="xs"
              type="button"
              variant="outline"
            >
              下一页
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
