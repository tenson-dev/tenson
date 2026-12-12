import { stateSlicesEqual, type RowData } from "@tanstack/react-table";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DataTableColumnDefList } from "./features";
import type { DataTableDensity } from "./types";

function fitColumns<TData extends RowData>(
  columns: DataTableColumnDefList<TData>,
  widths: Record<string, number>,
): DataTableColumnDefList<TData> {
  return columns.map((column) => {
    if ("columns" in column && column.columns) {
      return { ...column, columns: fitColumns(column.columns, widths) };
    }
    if (!column.id || !Object.hasOwn(widths, column.id)) return column;
    return { ...column, minSize: Math.max(column.minSize ?? 0, widths[column.id]!) };
  });
}

function measureWidths(elements: Set<HTMLElement>) {
  const widest = new Map<string, number>();
  for (const element of elements) {
    const contentWidth = element.getBoundingClientRect().width;
    if (!contentWidth) continue;
    const id = element.dataset.actionColumn!;
    const cell = getComputedStyle(element.parentElement!);
    const width =
      contentWidth +
      parseFloat(cell.paddingLeft) +
      parseFloat(cell.paddingRight) +
      parseFloat(cell.borderLeftWidth) +
      parseFloat(cell.borderRightWidth);
    widest.set(id, Math.max(widest.get(id) ?? 0, Math.ceil(width)));
  }
  return Object.fromEntries(widest);
}

export function useActionColumnSizing<TData extends RowData>(
  definitions: DataTableColumnDefList<TData>,
  density: DataTableDensity,
) {
  const [widths, setWidths] = useState<Record<string, number>>({});
  const elements = useRef(new Set<HTMLElement>());
  const observer = useRef<ResizeObserver | null>(null);

  const updateWidths = useCallback((next: Record<string, number>) => {
    setWidths((current) => (stateSlicesEqual(current, next) ? current : next));
  }, []);

  const register = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      const targets = elements.current;
      const resize = (observer.current ??= new ResizeObserver(() =>
        updateWidths(measureWidths(targets)),
      ));
      targets.add(element);
      resize.observe(element);
      return () => {
        resize.unobserve(element);
        targets.delete(element);
      };
    },
    [updateWidths],
  );

  // 密度只改变单元格内边距，按钮本身的 ResizeObserver 不会收到通知。
  useLayoutEffect(() => {
    if (elements.current.size) updateWidths(measureWidths(elements.current));
  }, [density, definitions, updateWidths]);

  // 只调整表格引擎的最小列宽，避免把当前语言的测量值写入用户视图。
  const columns = useMemo(
    () => (Object.keys(widths).length ? fitColumns(definitions, widths) : definitions),
    [definitions, widths],
  );
  return { columns, register };
}
