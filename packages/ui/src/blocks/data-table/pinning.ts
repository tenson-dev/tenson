import type { CellData, RowData } from "@tanstack/react-table";
import type { CSSProperties } from "react";

import type { DataTableColumn, DataTableHeader, DataTableInstance } from "./features";

const PINNED_HEADER_Z_INDEX = 30;
const PINNED_CELL_Z_INDEX = 10;
const DEFAULT_COLUMN_SIZING = { minSize: 20, size: 150, maxSize: Number.MAX_SAFE_INTEGER };

export interface PinningStyleOptions {
  isHeader?: boolean;
  useSizingVars?: boolean;
  useExplicitWidth?: boolean;
}

function sizingProperty(kind: "header" | "column" | "offset", id: string) {
  // String headers can become column IDs, including characters that CSS property names reject.
  const safeId = id.replaceAll(
    /[^a-zA-Z0-9-]/g,
    (character) => "_" + character.charCodeAt(0).toString(16) + "_",
  );
  return "--data-table-" + kind + "-" + safeId + (kind === "offset" ? "" : "-width");
}

export function columnWidth(id: string, kind: "header" | "column" = "column") {
  return "calc(var(" + sizingProperty(kind, id) + ") * 1px)";
}

export function clampColumnSize(
  size: number | undefined,
  column: { minSize?: number; maxSize?: number; size?: number },
) {
  return Math.min(
    Math.max(
      column.minSize ?? DEFAULT_COLUMN_SIZING.minSize,
      size ?? column.size ?? DEFAULT_COLUMN_SIZING.size,
    ),
    column.maxSize ?? DEFAULT_COLUMN_SIZING.maxSize,
  );
}

export const getColumnPinningStyle = <TData extends RowData, TValue extends CellData = unknown>(
  column: DataTableColumn<TData, TValue>,
  options: PinningStyleOptions = {},
): CSSProperties => {
  const pinned = column.getIsPinned();
  const style: CSSProperties = {};

  if (options.useExplicitWidth) {
    style.width = column.getSize();
  }

  if (!pinned) {
    return style;
  }

  style.position = "sticky";
  style.zIndex = options.isHeader ? PINNED_HEADER_Z_INDEX : PINNED_CELL_Z_INDEX;

  const offset =
    options.useSizingVars && column.columns.length === 0
      ? "calc(var(" + sizingProperty("offset", column.id) + ") * 1px)"
      : (pinned === "start" ? column.getStart("start") : column.getAfter("end")) + "px";
  style[pinned === "start" ? "insetInlineStart" : "insetInlineEnd"] = offset;

  return style;
};

export interface PinningDataAttributes {
  "data-pinned"?: "start" | "end";
  "data-last-pinned-start"?: "";
  "data-first-pinned-end"?: "";
}

export const getPinningDataAttributes = <TData extends RowData, TValue extends CellData = unknown>(
  column: DataTableColumn<TData, TValue>,
  startPinnedCount: number,
): PinningDataAttributes => {
  const pinned = column.getIsPinned();
  if (!pinned) {
    return {};
  }

  const attrs: PinningDataAttributes = {
    "data-pinned": pinned,
  };

  if (
    pinned === "start" &&
    startPinnedCount > 0 &&
    column.getPinnedIndex() === startPinnedCount - 1
  ) {
    attrs["data-last-pinned-start"] = "";
  }

  if (pinned === "end" && column.getPinnedIndex() === 0) {
    attrs["data-first-pinned-end"] = "";
  }

  return attrs;
};

export const computeColumnSizeVars = <TData extends RowData>(
  table: DataTableInstance<TData>,
  columns: readonly DataTableColumn<TData>[],
) => {
  const { columnSizingStart, deltaPercentage, deltaOffset } = table.state.columnResizing;
  const draftStarts = new Map(
    table.options.columnResizeMode === "onChange" ? [] : columnSizingStart,
  );
  const widths = new Map<string, number>();
  const vars: Record<string, number> = {};

  let totalSize = 0;
  for (const column of columns) {
    const startSize = draftStarts.get(column.id);
    let width = column.getSize();
    if (startSize !== undefined) {
      // Use the same drag delta and rounding as TanStack so widths match the committed result.
      const delta =
        startSize > 0
          ? startSize * (deltaPercentage ?? 0)
          : (deltaOffset ?? 0) / columnSizingStart.length;
      width = clampColumnSize(
        Math.round(Math.max(startSize + delta, 0) * 100) / 100,
        column.columnDef,
      );
    }
    widths.set(column.id, width);
    vars[sizingProperty("column", column.id)] = width;
    totalSize += width;
  }

  function setHeaderWidth(header: DataTableHeader<TData, unknown>): number {
    const width = header.subHeaders.length
      ? header.subHeaders.reduce((sum, child) => sum + setHeaderWidth(child), 0)
      : (widths.get(header.column.id) ?? header.getSize());
    vars[sizingProperty("header", header.id)] = width;
    return width;
  }

  for (const header of table.getHeaderGroups()[0]?.headers ?? []) {
    setHeaderWidth(header);
  }

  for (const pinned of [
    table.getStartVisibleLeafColumns(),
    table.getEndVisibleLeafColumns().toReversed(),
  ]) {
    let offset = 0;
    for (const column of pinned) {
      vars[sizingProperty("offset", column.id)] = offset;
      offset += widths.get(column.id) ?? column.getSize();
    }
  }

  return { totalSize, vars: vars as CSSProperties };
};
