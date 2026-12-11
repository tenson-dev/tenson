import {
  functionalUpdate,
  stateSlicesEqual,
  type RowData,
  type TableOptions,
  type Updater,
} from "@tanstack/react-table";
import { useCallback, useMemo, useRef, useState } from "react";

import { reconcileDataTableColumnOrder } from "./column-order";
import {
  isDataTableToolColumn,
  type DataTableColumnDefList,
  type DataTableFeatures,
} from "./features";
import { clampColumnSize } from "./pinning";
import type { DataTableProps, DataTableViewState } from "./types";

const EMPTY_VIEW = {
  density: "default",
  columnOrder: [],
  columnSizing: {},
  columnVisibility: {},
} satisfies DataTableViewState;

type DefaultColumn<TData extends RowData> = TableOptions<DataTableFeatures, TData>["defaultColumn"];

interface ViewColumn {
  id: string;
  canHide: boolean;
  canResize: boolean;
  tool: boolean;
  size?: number;
  minSize?: number;
  maxSize?: number;
}

function describeColumns<TData extends RowData>(
  columns: DataTableColumnDefList<TData>,
  defaultColumn: DefaultColumn<TData>,
  enableHiding: boolean,
): ViewColumn[] {
  return columns.flatMap((definition) => {
    if ("columns" in definition && definition.columns?.length) {
      return describeColumns(definition.columns, defaultColumn, enableHiding);
    }

    const column = { ...defaultColumn, ...definition };
    // Initial state must resolve the same leaf IDs as the engine before rendering the first row.
    const accessor = "accessorKey" in column ? column.accessorKey : undefined;
    const id =
      column.id ??
      (accessor === undefined ? undefined : String(accessor).replaceAll(".", "_")) ??
      (typeof column.header === "string" ? column.header : undefined);
    if (!id) throw new Error("DataTable column requires an ID");

    return [
      {
        id,
        canHide: enableHiding && column.enableHiding !== false,
        canResize: column.enableResizing !== false,
        tool: isDataTableToolColumn(column.meta),
        size: column.size,
        minSize: column.minSize,
        maxSize: column.maxSize,
      },
    ];
  });
}

function alignView(state: DataTableViewState, columns: readonly ViewColumn[]): DataTableViewState {
  const columnOrder = reconcileDataTableColumnOrder(
    columns.map(({ canHide, id, tool }) => ({ id, movable: canHide && !tool })),
    state.columnOrder,
  );
  const hidden: Array<[string, false]> = [];
  const sized: Array<[string, number]> = [];
  for (const column of columns) {
    const { canHide, canResize, id } = column;
    if (
      canHide &&
      Object.hasOwn(state.columnVisibility, id) &&
      state.columnVisibility[id] === false
    ) {
      hidden.push([id, false]);
    }
    if (!canResize || !Object.hasOwn(state.columnSizing, id)) continue;
    const width = state.columnSizing[id];
    if (width === undefined || !Number.isFinite(width)) continue;
    const clamped = clampColumnSize(width, column);
    if (clamped !== clampColumnSize(undefined, column)) {
      sized.push([id, clamped]);
    }
  }

  const columnVisibility = Object.fromEntries(hidden);
  const dataColumns = columns.filter(({ tool }) => !tool);
  const allDataHidden =
    dataColumns.length > 0 && dataColumns.every(({ id }) => Object.hasOwn(columnVisibility, id));
  return {
    density: state.density,
    columnOrder,
    columnSizing: Object.fromEntries(sized),
    columnVisibility: allDataHidden ? {} : columnVisibility,
  };
}

export function useDataTableViewState<TData extends RowData>(props: DataTableProps<TData>) {
  const {
    columns: definitions,
    defaultViewState,
    enableHiding = true,
    onViewStateChange,
    onViewStateCommit,
    tableOptions,
    viewState,
  } = props;
  const columnOptions = tableOptions?.defaultColumn;
  const defaultColumn = useMemo(() => ({ maxSize: 2000, ...columnOptions }), [columnOptions]);
  const columns = useMemo(
    () => describeColumns(definitions, defaultColumn, enableHiding),
    [defaultColumn, definitions, enableHiding],
  );
  const defaults = useMemo(
    () => alignView({ ...EMPTY_VIEW, ...defaultViewState }, columns),
    [columns, defaultViewState],
  );
  const [localView, setLocalView] = useState<DataTableViewState>();
  const current = useMemo(
    () => alignView(viewState ?? localView ?? defaults, columns),
    [columns, defaults, localView, viewState],
  );
  const pending = useRef<{ previous: DataTableViewState; next: DataTableViewState } | null>(null);

  const setSlice = useCallback(
    <K extends keyof DataTableViewState>(key: K, update: Updater<DataTableViewState[K]>) => {
      const change = pending.current;
      const uncontrolled = viewState === undefined;
      const previous = uncontrolled ? (change?.next ?? current) : current;
      const next = alignView(
        { ...previous, [key]: functionalUpdate(update, previous[key]) },
        columns,
      );
      if (stateSlicesEqual(previous, next)) return;

      const previousCommit =
        change && (uncontrolled || stateSlicesEqual(change.next, current))
          ? change.previous
          : previous;
      pending.current = { previous: previousCommit, next };
      if (uncontrolled) setLocalView(next);
      onViewStateChange?.(next);
    },
    [columns, current, onViewStateChange, viewState],
  );

  const commit = useCallback(
    (isResizing: boolean) => {
      const change = pending.current;
      // The resize atom remains active until TanStack has published the final width.
      if (isResizing || !change || !stateSlicesEqual(current, change.next)) return;
      pending.current = null;
      if (!stateSlicesEqual(change.previous, current)) {
        onViewStateCommit?.({ type: "change", state: current });
      }
    },
    [current, onViewStateCommit],
  );

  const reset = useCallback(() => {
    pending.current = null;
    if (viewState === undefined) setLocalView(undefined);
    onViewStateChange?.(defaults);
    onViewStateCommit?.({ type: "reset", state: defaults });
  }, [defaults, onViewStateChange, onViewStateCommit, viewState]);

  return { current, defaultColumn, defaults, commit, reset, setSlice };
}
