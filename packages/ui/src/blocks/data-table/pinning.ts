import type { CellData, RowData } from "@tanstack/react-table";
import type { CSSProperties } from "react";

import type { DataTableColumn, DataTableInstance } from "./features";

const PINNED_HEADER_Z_INDEX = 30;
const PINNED_CELL_Z_INDEX = 10;

export interface PinningStyleOptions {
  isHeader?: boolean;
  useSizeVar?: boolean;
  useExplicitWidth?: boolean;
}

export const getColumnPinningStyle = <TData extends RowData, TValue extends CellData = unknown>(
  column: DataTableColumn<TData, TValue>,
  options: PinningStyleOptions = {},
): CSSProperties => {
  const pinned = column.getIsPinned();
  const style: CSSProperties = {};

  if (options.useSizeVar) {
    const varName = options.isHeader
      ? `--data-table-header-${column.id}-width`
      : `--data-table-column-${column.id}-width`;
    style.width = `calc(var(${varName}) * 1px)`;
  } else if (options.useExplicitWidth) {
    style.width = column.getSize();
  }

  if (!pinned) {
    return style;
  }

  style.position = "sticky";
  style.zIndex = options.isHeader ? PINNED_HEADER_Z_INDEX : PINNED_CELL_Z_INDEX;

  if (pinned === "start") {
    style.insetInlineStart = `${column.getStart("start")}px`;
  } else {
    style.insetInlineEnd = `${column.getAfter("end")}px`;
  }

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
): CSSProperties => {
  const headers = table.getFlatHeaders();
  const vars: Record<string, number> = {};

  for (const header of headers) {
    vars[`--data-table-header-${header.id}-width`] = header.getSize();
    vars[`--data-table-column-${header.column.id}-width`] = header.column.getSize();
  }

  return vars as unknown as CSSProperties;
};
