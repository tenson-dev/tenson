import type { ColumnOrderState } from "@tanstack/react-table";

interface ColumnOrderItem {
  id: string;
  movable: boolean;
}

export function reconcileDataTableColumnOrder(
  columns: readonly ColumnOrderItem[],
  order: readonly string[],
): ColumnOrderState {
  const movableIds = new Set(columns.filter((column) => column.movable).map((column) => column.id));
  const savedIds = order.filter((id) => movableIds.has(id));
  const orderedIds = [...new Set([...savedIds, ...movableIds])];
  let next = 0;

  // Fill only movable slots so a saved order cannot dislodge any anchored column.
  return columns.map((column) => (column.movable ? orderedIds[next++]! : column.id));
}
