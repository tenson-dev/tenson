"use client";

import type { RowData } from "@tanstack/react-table";
import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "cn";
import { Fragment, useEffect, useMemo, useRef } from "react";
import type {
  ComponentPropsWithoutRef,
  CSSProperties,
  MouseEvent,
  ReactNode,
  TouchEvent,
} from "react";

import { useDataTable } from "./context";
import {
  getDataTableColumnLabel,
  type DataTableHeader,
  type DataTableInstance,
  type DataTableRow,
} from "./features";
import {
  clampColumnSize,
  columnWidth,
  computeColumnSizeVars,
  getColumnPinningStyle,
  getPinningDataAttributes,
} from "./pinning";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table-primitives";

const DEFAULT_VIRTUAL_MAX_HEIGHT = 480;
const DEFAULT_LOADING_ROWS = 5;
const VIRTUAL_INITIAL_WIDTH = 800;

const INTERACTIVE_DESCENDANT_SELECTOR =
  'a, button, input, select, textarea, label, [role="button"], [role="checkbox"], [role="menuitem"], [role="option"], [data-slot="data-table-resizer"]';

const isInteractiveTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(INTERACTIVE_DESCENDANT_SELECTOR) !== null;

const resolveMaxHeight = (
  maxHeight: number | string | undefined,
  virtualized: boolean,
): number | string | undefined => {
  if (maxHeight !== undefined) {
    return maxHeight;
  }
  if (virtualized) {
    return DEFAULT_VIRTUAL_MAX_HEIGHT;
  }
  return undefined;
};

const getAriaSort = (
  sorted: false | "asc" | "desc",
): "ascending" | "descending" | "none" | undefined => {
  if (sorted === "asc") {
    return "ascending";
  }
  if (sorted === "desc") {
    return "descending";
  }
  return undefined;
};

export interface DataTableEmptyProps {
  /**
   * Optional icon rendered above the heading.
   */
  icon?: ReactNode;
  /**
   * Heading text (defaults to `labels.emptyTitle`).
   */
  title?: ReactNode;
  /**
   * Supporting description text (defaults to `labels.emptyDescription`).
   */
  description?: ReactNode;
  /**
   * Optional action button or link below the description.
   */
  action?: ReactNode;
  /**
   * Custom class name.
   */
  className?: string;
}

export const DataTableEmpty = ({
  action,
  className,
  description,
  icon,
  title,
}: DataTableEmptyProps) => {
  const { labels } = useDataTable();

  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-1.5 px-4 py-12 text-center",
        className,
      )}
      data-slot="data-table-empty"
    >
      {icon ? <div className="mb-1 text-muted-foreground">{icon}</div> : null}
      <p className="text-sm font-medium text-foreground">{title ?? labels.emptyTitle}</p>
      {description === null ? null : (
        <p className="max-w-sm text-xs text-muted-foreground">
          {description ?? labels.emptyDescription}
        </p>
      )}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
};
DataTableEmpty.displayName = "DataTableEmpty";

export interface DataTableLoadingProps {
  /**
   * Number of skeleton rows to render.
   * @default 5
   */
  rows?: number;
  /**
   * Number of skeleton columns per row (defaults to the current visible leaf column count).
   */
  columns?: number;
  /**
   * Custom class name.
   */
  className?: string;
}

export const DataTableLoading = ({
  className,
  columns,
  rows = DEFAULT_LOADING_ROWS,
}: DataTableLoadingProps) => {
  const { labels, table } = useDataTable();
  const columnCount = Math.max(1, columns ?? table.getVisibleLeafColumns().length);

  return (
    <>
      {Array.from({ length: rows }, (_, rowIdx) => (
        <TableRow
          aria-busy="true"
          aria-label={rowIdx === 0 ? labels.loading : undefined}
          className={cn("hover:bg-background", className)}
          data-slot="data-table-loading-row"
          key={`loading-row-${rowIdx}`}
        >
          {Array.from({ length: columnCount }, (__, colIdx) => (
            <TableCell key={`loading-cell-${rowIdx}-${colIdx}`}>
              <div
                className="h-4 animate-pulse rounded-sm bg-muted motion-reduce:animate-none"
                style={{
                  width: `${60 + ((rowIdx * 17 + colIdx * 23) % 35)}%`,
                }}
              />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
};
DataTableLoading.displayName = "DataTableLoading";

interface ResizeHandleProps<TData extends RowData> {
  header: DataTableHeader<TData, unknown>;
}

const KEYBOARD_RESIZE_STEP = 16;
const KEYBOARD_RESIZE_LARGE_STEP = 32;

const ResizeHandle = <TData extends RowData>({ header }: ResizeHandleProps<TData>) => {
  const { labels } = useDataTable<TData>();
  const isResizing = header.column.getIsResizing();
  const resizeHandler = header.getResizeHandler();

  const resetColumnWidths = () => {
    // TanStack stores a grouped resize under the visible leaf IDs.
    const leafIds = new Set(header.getLeafHeaders().map((leaf) => leaf.column.id));
    header.table.setColumnSizing((current) =>
      Object.fromEntries([
        ...Object.entries(current).filter(([id]) => !leafIds.has(id)),
        ...Object.entries(header.table.initialState.columnSizing).filter(([id]) => leafIds.has(id)),
      ]),
    );
  };

  const resolveDirection = (element: HTMLElement): "ltr" | "rtl" =>
    typeof window !== "undefined" && window.getComputedStyle(element).direction === "rtl"
      ? "rtl"
      : "ltr";

  const startPointerResize = (
    event: MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>,
  ) => {
    event.stopPropagation();
    const direction = resolveDirection(event.currentTarget);
    if (header.table.options.columnResizeDirection !== direction) {
      header.table.setOptions((prev) => ({ ...prev, columnResizeDirection: direction }));
    }
    resizeHandler(event);
  };

  return (
    <button
      aria-label={labels.resizeColumn(getDataTableColumnLabel(header.column, labels))}
      className={cn(
        "group/resizer absolute inset-y-0 inset-e-0 z-10 w-2.5 cursor-col-resize touch-none select-none",
        "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
      )}
      data-resizing={isResizing ? "" : undefined}
      data-slot="data-table-resizer"
      onClick={(event) => {
        event.stopPropagation();
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        resetColumnWidths();
      }}
      onKeyDown={(event) => {
        if (event.key === "Home") {
          event.preventDefault();
          event.stopPropagation();
          resetColumnWidths();
          return;
        }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        const isRtl = resolveDirection(event.currentTarget) === "rtl";
        const step = event.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP;
        const rawDelta = event.key === "ArrowRight" ? step : -step;
        const delta = isRtl ? -rawDelta : rawDelta;
        const leafColumns = header
          .getLeafHeaders()
          .map((leaf) => leaf.column)
          .filter((column) => column.getCanResize());
        if (leafColumns.length === 0) return;

        header.table.setColumnSizing((current) => {
          const next = { ...current };
          for (const column of leafColumns) {
            next[column.id] = clampColumnSize(column.getSize() + delta, column.columnDef);
          }
          return next;
        });
      }}
      onMouseDown={startPointerResize}
      onTouchStart={startPointerResize}
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-y-1.5 inset-e-0.5 w-0.5 rounded-full bg-border/70 transition-colors group-hover/resizer:bg-primary group-focus-visible/resizer:bg-primary",
          isResizing && "w-0.5 bg-primary opacity-100",
        )}
      />
    </button>
  );
};

type VirtualEntry<TData extends RowData> =
  | { kind: "row"; key: string; row: DataTableRow<TData> }
  | { kind: "sub"; key: string; row: DataTableRow<TData> };

interface VirtualizedBodyProps<TData extends RowData> {
  scrollElement: () => HTMLDivElement | null;
  table: DataTableInstance<TData>;
  rows: DataTableRow<TData>[];
  startPinnedCount: number;
  hasPinning: boolean;
  isResizingEnabled: boolean;
  estimateRowHeight: number;
  overscan: number;
  initialHeight: number;
  renderSubComponent?: (props: { row: DataTableRow<TData> }) => ReactNode;
  onRowClick?: (row: DataTableRow<TData>, event: MouseEvent<HTMLTableRowElement>) => void;
  getRowClassName?: (row: DataTableRow<TData>) => string | undefined;
}

const DataTableVirtualizedBody = <TData extends RowData>({
  estimateRowHeight,
  getRowClassName,
  hasPinning,
  initialHeight,
  isResizingEnabled,
  onRowClick,
  overscan,
  renderSubComponent,
  rows,
  scrollElement,
  startPinnedCount,
  table,
}: VirtualizedBodyProps<TData>) => {
  const entries = useMemo<VirtualEntry<TData>[]>(() => {
    const list: VirtualEntry<TData>[] = [];
    for (const row of rows) {
      list.push({ key: row.id, kind: "row", row });
      if (renderSubComponent && row.getIsExpanded()) {
        list.push({ key: `${row.id}__sub`, kind: "sub", row });
      }
    }
    return list;
  }, [renderSubComponent, rows]);

  // oxlint-disable-next-line react/incompatible-library -- @tanstack/react-virtual returns an imperative virtualizer instance
  const virtualizer = useVirtualizer({
    count: entries.length,
    estimateSize: () => estimateRowHeight,
    getItemKey: (index) => entries[index]?.key ?? index,
    getScrollElement: scrollElement,
    initialRect: { height: initialHeight, width: VIRTUAL_INITIAL_WIDTH },
    measureElement: (element) => {
      const { height } = element.getBoundingClientRect();
      return height > 0 ? height : estimateRowHeight;
    },
    observeElementRect: (instance, onMeasure) =>
      observeElementRect(instance, (rect) => {
        if (rect.height === 0 && initialHeight > 0) {
          onMeasure({
            height: initialHeight,
            width: rect.width > 0 ? rect.width : VIRTUAL_INITIAL_WIDTH,
          });
          return;
        }
        onMeasure(rect);
      }),
    overscan,
    useFlushSync: false,
  });

  useEffect(() => {
    // Measurements from the previous density also cover rows that are currently off screen.
    virtualizer.measure();
  }, [estimateRowHeight, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <TableBody className="relative grid" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      {virtualItems.map((virtualItem) => {
        const entry = entries[virtualItem.index];
        if (!entry) {
          return null;
        }

        const positionStyle: CSSProperties = {
          display: "flex",
          insetInlineStart: 0,
          position: "absolute",
          top: 0,
          transform: `translateY(${virtualItem.start}px)`,
          width: "100%",
        };

        if (entry.kind === "sub") {
          return (
            <tr
              className="border-b border-border bg-muted/40"
              data-index={virtualItem.index}
              data-slot="data-table-sub-row"
              key={entry.key}
              ref={virtualizer.measureElement}
              style={positionStyle}
            >
              <td className="w-full px-4 py-3">{renderSubComponent?.({ row: entry.row })}</td>
            </tr>
          );
        }

        const { row } = entry;
        const isSelected = row.getIsSelected();
        const isExpanded = row.getIsExpanded();
        const extraRowClass = getRowClassName?.(row);

        return (
          <TableRow
            className={cn("items-stretch", extraRowClass)}
            data-clickable={onRowClick ? "" : undefined}
            data-depth={row.depth > 0 ? row.depth : undefined}
            data-expanded={isExpanded ? "" : undefined}
            data-index={virtualItem.index}
            data-selected={isSelected ? "" : undefined}
            key={entry.key}
            onClick={
              onRowClick
                ? (event) => {
                    if (isInteractiveTarget(event.target)) {
                      return;
                    }
                    onRowClick(row, event);
                  }
                : undefined
            }
            ref={virtualizer.measureElement}
            style={positionStyle}
          >
            {row.getVisibleCells().map((cell) => {
              const { meta } = cell.column.columnDef;
              const pinningStyle = getColumnPinningStyle(cell.column);
              const pinningAttrs = hasPinning
                ? getPinningDataAttributes(cell.column, startPinnedCount)
                : {};
              const width = isResizingEnabled ? columnWidth(cell.column.id) : cell.column.getSize();
              const cellStyle: CSSProperties = {
                ...pinningStyle,
                display: "flex",
                flex: "1 0 auto",
                minWidth: width,
                width,
              };

              return (
                <TableCell
                  align={meta?.align}
                  aria-label={meta?.getCellAriaLabel?.(cell.getValue())}
                  className={cn(
                    "items-center overflow-hidden",
                    meta?.align === "right" && "justify-end",
                    meta?.align === "center" && "justify-center",
                    meta?.cellClassName,
                  )}
                  key={cell.id}
                  style={cellStyle}
                  {...pinningAttrs}
                >
                  <table.FlexRender cell={cell} />
                </TableCell>
              );
            })}
          </TableRow>
        );
      })}
    </TableBody>
  );
};

const VIRTUAL_ALIGN_CLASS_MAP = {
  center: "justify-center",
  left: undefined,
  right: "justify-end",
} as const;

const resolveHeaderStyle = <TData extends RowData>(
  header: DataTableHeader<TData, unknown>,
  pinningStyle: CSSProperties,
  useVirtualLayout: boolean,
  isResizingEnabled: boolean,
): CSSProperties => {
  if (useVirtualLayout) {
    const width = isResizingEnabled ? columnWidth(header.id, "header") : header.getSize();
    return {
      ...pinningStyle,
      display: "flex",
      // A separate undefined flexGrow resets the shorthand to zero in the browser.
      flex: `${isResizingEnabled ? header.colSpan : 1} 0 auto`,
      minWidth: width,
      width,
    };
  }
  return pinningStyle;
};

interface DataTableHeaderCellProps<TData extends RowData> {
  header: DataTableHeader<TData, unknown>;
  table: DataTableInstance<TData>;
  useVirtualLayout: boolean;
  hasPinning: boolean;
  isResizingEnabled: boolean;
  startPinnedCount: number;
}

const DataTableHeaderCell = <TData extends RowData>({
  hasPinning,
  header,
  isResizingEnabled,
  startPinnedCount,
  table,
  useVirtualLayout,
}: DataTableHeaderCellProps<TData>) => {
  const { meta } = header.column.columnDef;
  const sorted = header.column.getIsSorted();
  const isResizing = header.column.getIsResizing();
  const pinningStyle = getColumnPinningStyle(header.column, {
    isHeader: true,
    useExplicitWidth: hasPinning && !isResizingEnabled,
  });
  const pinningAttrs = hasPinning ? getPinningDataAttributes(header.column, startPinnedCount) : {};
  const headerStyle = resolveHeaderStyle(header, pinningStyle, useVirtualLayout, isResizingEnabled);
  const align = meta?.align ?? "left";
  const virtualAlignClass = useVirtualLayout ? VIRTUAL_ALIGN_CLASS_MAP[align] : undefined;

  return (
    <TableHead
      align={meta?.align}
      aria-sort={getAriaSort(sorted)}
      className={cn(useVirtualLayout && "items-center", virtualAlignClass, meta?.headerClassName)}
      colSpan={header.colSpan > 1 ? header.colSpan : undefined}
      data-resizing={isResizing ? "" : undefined}
      data-sort={sorted || undefined}
      style={headerStyle}
      {...pinningAttrs}
    >
      {header.isPlaceholder ? null : <table.FlexRender header={header} />}
      {isResizingEnabled && header.column.getCanResize() ? <ResizeHandle header={header} /> : null}
    </TableHead>
  );
};

interface StandardBodyProps<TData extends RowData> {
  table: DataTableInstance<TData>;
  rows: DataTableRow<TData>[];
  visibleColumnCount: number;
  startPinnedCount: number;
  hasPinning: boolean;
  isResizingEnabled: boolean;
  showInitialSkeleton: boolean;
  showEmpty: boolean;
  loadingFallback?: ReactNode;
  loadingRows: number;
  emptyNode: ReactNode;
  renderSubComponent?: (props: { row: DataTableRow<TData> }) => ReactNode;
  onRowClick?: (row: DataTableRow<TData>, event: MouseEvent<HTMLTableRowElement>) => void;
  getRowClassName?: (row: DataTableRow<TData>) => string | undefined;
}

const DataTableStandardBody = <TData extends RowData>({
  emptyNode,
  getRowClassName,
  hasPinning,
  isResizingEnabled,
  loadingFallback,
  loadingRows,
  onRowClick,
  renderSubComponent,
  rows,
  showEmpty,
  showInitialSkeleton,
  startPinnedCount,
  table,
  visibleColumnCount,
}: StandardBodyProps<TData>) => (
  <TableBody>
    {showInitialSkeleton ? (loadingFallback ?? <DataTableLoading rows={loadingRows} />) : null}

    {showEmpty ? (
      <tr data-slot="data-table-empty-row">
        <td className="p-0" colSpan={visibleColumnCount}>
          {emptyNode}
        </td>
      </tr>
    ) : null}

    {rows.map((row) => {
      const isSelected = row.getIsSelected();
      const isExpanded = row.getIsExpanded();
      const extraRowClass = getRowClassName?.(row);

      return (
        <Fragment key={row.id}>
          <TableRow
            className={extraRowClass}
            data-clickable={onRowClick ? "" : undefined}
            data-depth={row.depth > 0 ? row.depth : undefined}
            data-expanded={isExpanded ? "" : undefined}
            data-selected={isSelected ? "" : undefined}
            onClick={
              onRowClick
                ? (event) => {
                    if (isInteractiveTarget(event.target)) {
                      return;
                    }
                    onRowClick(row, event);
                  }
                : undefined
            }
          >
            {row.getVisibleCells().map((cell) => {
              const { meta } = cell.column.columnDef;
              const pinningStyle = getColumnPinningStyle(cell.column, {
                useExplicitWidth: hasPinning && !isResizingEnabled,
              });
              const pinningAttrs = hasPinning
                ? getPinningDataAttributes(cell.column, startPinnedCount)
                : {};

              return (
                <TableCell
                  align={meta?.align}
                  aria-label={meta?.getCellAriaLabel?.(cell.getValue())}
                  className={cn(isResizingEnabled && "truncate", meta?.cellClassName)}
                  key={cell.id}
                  style={pinningStyle}
                  {...pinningAttrs}
                >
                  <table.FlexRender cell={cell} />
                </TableCell>
              );
            })}
          </TableRow>
          {renderSubComponent && isExpanded ? (
            <tr className="border-b border-border bg-muted/40" data-slot="data-table-sub-row">
              <td className="px-4 py-3" colSpan={visibleColumnCount}>
                {renderSubComponent({ row })}
              </td>
            </tr>
          ) : null}
        </Fragment>
      );
    })}
  </TableBody>
);

const resolveTableStyle = (
  totalSize: number,
  useVirtualLayout: boolean,
  isResizingEnabled: boolean,
  hasPinning: boolean,
): CSSProperties | undefined => {
  if (useVirtualLayout) {
    return {
      display: "grid",
      minWidth: totalSize,
      width: "100%",
    };
  }
  if (isResizingEnabled) {
    return {
      minWidth: "100%",
      tableLayout: "fixed",
      width: totalSize,
    };
  }
  if (hasPinning) {
    return {
      minWidth: totalSize,
    };
  }
};

export interface DataTableContentProps extends Omit<ComponentPropsWithoutRef<"div">, "children"> {
  /**
   * Custom empty state override when zero rows are available.
   */
  empty?: ReactNode;
  /**
   * Custom skeleton/loading rows override when `loading` is true and no rows are rendered yet.
   */
  loadingFallback?: ReactNode;
  /**
   * Number of skeleton rows shown during initial loading.
   * @default 5
   */
  loadingRows?: number;
  /**
   * Custom class name applied to the inner `<table>` element.
   */
  tableClassName?: string;
}

export const DataTableContent = ({
  className,
  empty,
  loadingFallback,
  loadingRows = DEFAULT_LOADING_ROWS,
  style,
  tableClassName,
  ...props
}: DataTableContentProps) => {
  const {
    bordered,
    density,
    empty: contextEmpty,
    enableColumnResizing,
    estimateRowHeight,
    getRowClassName,
    labels,
    loading,
    maxHeight,
    onRowClick,
    overscan,
    renderSubComponent,
    stickyHeader,
    striped,
    table,
    virtualized,
  } = useDataTable();

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const headerGroups = table.getHeaderGroups();
  const { rows } = table.getRowModel();
  const visibleColumnCount = Math.max(1, table.getVisibleLeafColumns().length);
  const startPinnedCount = table.getStartVisibleLeafColumns().length;
  const hasPinning = table.getIsSomeColumnsPinned();
  const isResizingEnabled = enableColumnResizing || table.options.enableColumnResizing === true;
  const resolvedStickyHeader = stickyHeader || virtualized;
  const resolvedMaxHeight = resolveMaxHeight(maxHeight, virtualized);
  const showInitialSkeleton = loading && rows.length === 0;
  const showRefreshBar = loading && rows.length > 0;
  const showEmpty = !loading && rows.length === 0;
  const useVirtualLayout = virtualized && rows.length > 0;

  const visibleColumns = isResizingEnabled
    ? [
        ...table.getStartVisibleLeafColumns(),
        ...table.getCenterVisibleLeafColumns(),
        ...table.getEndVisibleLeafColumns(),
      ]
    : [];
  const scrollStyle: CSSProperties = {
    ...(isResizingEnabled ? computeColumnSizeVars(table, visibleColumns) : undefined),
    ...style,
    maxHeight: resolvedMaxHeight,
  };

  const tableStyle = resolveTableStyle(
    table.getTotalSize(),
    useVirtualLayout,
    isResizingEnabled,
    hasPinning,
  );

  const initialVirtualHeight =
    typeof resolvedMaxHeight === "number" ? resolvedMaxHeight : DEFAULT_VIRTUAL_MAX_HEIGHT;

  const emptyNode = empty ?? contextEmpty ?? <DataTableEmpty />;

  return (
    <div
      className={cn(
        "relative w-full overflow-auto rounded-lg border border-border bg-background",
        className,
      )}
      data-loading={loading ? "" : undefined}
      data-slot="data-table-content"
      data-virtualized={virtualized ? "" : undefined}
      ref={scrollContainerRef}
      style={scrollStyle}
      {...props}
    >
      {showRefreshBar ? (
        <div
          aria-busy="true"
          className="sticky inset-x-0 top-0 z-40 h-0.5 w-full overflow-hidden bg-muted"
          data-slot="data-table-loading-bar"
        >
          <progress aria-label={labels.loading} className="sr-only" />
          <div
            className="h-full w-2/5 rounded-full bg-primary"
            data-slot="data-table-loading-bar-indicator"
          />
        </div>
      ) : null}

      <Table
        bordered={bordered}
        className={cn(showRefreshBar && "opacity-75 transition-opacity", tableClassName)}
        density={density}
        stickyHeader={resolvedStickyHeader}
        striped={striped}
        style={tableStyle}
      >
        {isResizingEnabled && !useVirtualLayout ? (
          // Give each leaf its width even when the first header row contains grouped headers.
          <colgroup>
            {visibleColumns.map((column) => (
              <col key={column.id} style={{ width: columnWidth(column.id) }} />
            ))}
          </colgroup>
        ) : null}
        <TableHeader className={useVirtualLayout ? "grid" : undefined}>
          {headerGroups.map((headerGroup) => (
            <tr
              className={useVirtualLayout ? "flex w-full" : undefined}
              data-slot="table-header-row"
              key={headerGroup.id}
            >
              {headerGroup.headers.map((header) => (
                <DataTableHeaderCell
                  hasPinning={hasPinning}
                  header={header}
                  isResizingEnabled={isResizingEnabled}
                  key={header.id}
                  startPinnedCount={startPinnedCount}
                  table={table}
                  useVirtualLayout={useVirtualLayout}
                />
              ))}
            </tr>
          ))}
        </TableHeader>

        {useVirtualLayout ? (
          <DataTableVirtualizedBody
            estimateRowHeight={estimateRowHeight}
            getRowClassName={getRowClassName}
            hasPinning={hasPinning}
            initialHeight={initialVirtualHeight}
            isResizingEnabled={isResizingEnabled}
            onRowClick={onRowClick}
            overscan={overscan}
            renderSubComponent={renderSubComponent}
            rows={rows}
            scrollElement={() => scrollContainerRef.current}
            startPinnedCount={startPinnedCount}
            table={table}
          />
        ) : (
          <DataTableStandardBody
            emptyNode={emptyNode}
            getRowClassName={getRowClassName}
            hasPinning={hasPinning}
            isResizingEnabled={isResizingEnabled}
            loadingFallback={loadingFallback}
            loadingRows={loadingRows}
            onRowClick={onRowClick}
            renderSubComponent={renderSubComponent}
            rows={rows}
            showEmpty={showEmpty}
            showInitialSkeleton={showInitialSkeleton}
            startPinnedCount={startPinnedCount}
            table={table}
            visibleColumnCount={visibleColumnCount}
          />
        )}
      </Table>
    </div>
  );
};
DataTableContent.displayName = "DataTableContent";
