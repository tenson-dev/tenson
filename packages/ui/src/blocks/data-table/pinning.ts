import { columnSizingFeature, type CellData, type RowData } from "@tanstack/react-table";
import type { CSSProperties } from "react";

import type { DataTableColumn, DataTableFeatures, DataTableInstance } from "./features";

const PINNED_HEADER_Z_INDEX = 30;
const PINNED_CELL_Z_INDEX = 10;
const DEFAULT_COLUMN_SIZING = columnSizingFeature.getDefaultColumnDef!<
  DataTableFeatures,
  RowData
>();

export interface PinningStyleOptions {
  isHeader?: boolean;
  useExplicitWidth?: boolean;
}

function sizingProperty(kind: "header" | "column", id: string) {
  // String headers can become column IDs, including characters that CSS property names reject.
  const safeId = id.replaceAll(
    /[^a-zA-Z0-9-]/g,
    (character) => "_" + character.charCodeAt(0).toString(16) + "_",
  );
  return "--data-table-" + kind + "-" + safeId + "-width";
}

export function columnWidth(id: string, kind: "header" | "column" = "column") {
  return "calc(var(" + sizingProperty(kind, id) + ") * 1px)";
}

export function clampColumnSize(
  size: number | undefined,
  column: { minSize?: number; maxSize?: number; size?: number },
) {
  const { min, max } = columnWidthBounds(column);
  return Math.min(Math.max(min, size ?? column.size ?? DEFAULT_COLUMN_SIZING.size!), max);
}

export function columnWidthBounds(column: { minSize?: number; maxSize?: number }) {
  return {
    min: column.minSize ?? DEFAULT_COLUMN_SIZING.minSize!,
    max: column.maxSize ?? DEFAULT_COLUMN_SIZING.maxSize!,
  };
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

  const offset = (pinned === "start" ? column.getStart("start") : column.getAfter("end")) + "px";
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
): CSSProperties => {
  const vars: Record<string, number> = {};

  for (const column of columns) {
    vars[sizingProperty("column", column.id)] = column.getSize();
  }

  for (const header of table.getFlatHeaders()) {
    vars[sizingProperty("header", header.id)] = header.getSize();
  }

  return vars as CSSProperties;
};
