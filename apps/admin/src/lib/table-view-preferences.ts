import {
  type ColumnSizingState,
  type DataTableColumnDefList,
  isDataTableToolColumn,
  reconcileDataTableColumnOrder,
} from "@workspace/ui/blocks/data-table";
import { z } from "zod";

import type { DashboardSession } from "./auth-bootstrap";

const VERSION = 1;

export const TABLE_VIEW_COLUMN_SIZING_DEFAULTS = { minSize: 20, maxSize: 2000 };

function isValidColumnWidth(width: unknown): width is number {
  return typeof width === "number" && Number.isFinite(width) && width > 0;
}

const snapshotSchema = z.strictObject({
  version: z.literal(VERSION),
  density: z.enum(["compact", "default", "comfortable"]),
  columnVisibility: z.record(z.string(), z.boolean()),
  columnOrder: z.array(z.string()),
  columnSizing: z
    .record(z.string(), z.unknown())
    .transform((sizes) =>
      Object.fromEntries(
        Object.entries(sizes).filter((entry): entry is [string, number] =>
          isValidColumnWidth(entry[1]),
        ),
      ),
    ),
});

export type TableViewPreferences = Omit<z.infer<typeof snapshotSchema>, "version">;

interface TableViewPreferenceColumn {
  id: string;
  canHide: boolean;
  canResize: boolean;
  minSize: number;
  maxSize: number;
  toolColumn: boolean;
}

export function describeTableViewColumns<TData extends object>(
  definitions: DataTableColumnDefList<TData>,
): TableViewPreferenceColumn[] {
  return definitions.flatMap((column) => {
    if ("columns" in column && column.columns?.length) {
      return describeTableViewColumns(column.columns);
    }

    // Match TanStack Table's leaf IDs before the controlled table receives its restored state.
    const accessorId =
      "accessorKey" in column && column.accessorKey !== undefined
        ? String(column.accessorKey).replaceAll(".", "_")
        : undefined;
    const id = column.id ?? accessorId ?? (typeof column.header === "string" ? column.header : "");
    if (!id) throw new Error("Table view preferences require a column ID");
    return [
      {
        id,
        canHide: column.enableHiding !== false,
        canResize: column.enableResizing !== false,
        minSize: column.minSize ?? TABLE_VIEW_COLUMN_SIZING_DEFAULTS.minSize,
        maxSize: column.maxSize ?? TABLE_VIEW_COLUMN_SIZING_DEFAULTS.maxSize,
        toolColumn: isDataTableToolColumn(id, column.meta),
      },
    ];
  });
}

export function reconcileTableViewPreferences(
  preferences: TableViewPreferences,
  columns: readonly TableViewPreferenceColumn[],
): TableViewPreferences {
  const dataColumns = columns.filter((column) => !column.toolColumn);
  const columnOrder = reconcileDataTableColumnOrder(
    columns.map(({ id, canHide, toolColumn }) => ({ id, movable: canHide && !toolColumn })),
    preferences.columnOrder,
  );
  const hasCustomOrder = columnOrder.some((id, index) => columns[index]?.id !== id);
  const hiddenColumns = dataColumns.filter(
    ({ id, canHide }) =>
      canHide &&
      Object.hasOwn(preferences.columnVisibility, id) &&
      preferences.columnVisibility[id] === false,
  );

  return {
    ...preferences,
    columnOrder: hasCustomOrder ? columnOrder : [],
    columnVisibility:
      hiddenColumns.length === dataColumns.length
        ? {}
        : Object.fromEntries(hiddenColumns.map(({ id }) => [id, false])),
    columnSizing: reconcileColumnSizing(preferences.columnSizing, columns),
  };
}

function reconcileColumnSizing(
  sizes: ColumnSizingState,
  columns: readonly TableViewPreferenceColumn[],
): ColumnSizingState {
  return Object.fromEntries(
    columns.flatMap(({ canResize, id, minSize, maxSize }) => {
      if (!canResize || !Object.hasOwn(sizes, id)) return [];
      const width = sizes[id];
      return isValidColumnWidth(width) ? [[id, Math.min(Math.max(width, minSize), maxSize)]] : [];
    }),
  );
}

export function getTableViewPreferenceStorageKey(
  tableKey: string,
  session?: Pick<DashboardSession, "userId" | "impersonatedBy">,
  persist = true,
): string | null {
  if (!persist || session?.impersonatedBy != null) return null;
  const userScope = session ? "user:" + encodeURIComponent(session.userId) : "anonymous";
  return (
    "tanstack-admin:table-view:v" + VERSION + ":" + userScope + ":" + encodeURIComponent(tableKey)
  );
}

export function readTableViewPreferences(
  key: string | null,
  storage?: Pick<Storage, "getItem">,
): TableViewPreferences | null {
  if (key === null) return null;
  try {
    const raw = (storage ?? window.localStorage).getItem(key);
    if (raw === null) return null;
    const result = snapshotSchema.safeParse(JSON.parse(raw));
    if (!result.success) return null;
    const { version: _version, ...preferences } = result.data;
    return preferences;
  } catch {
    return null;
  }
}

export function saveTableViewPreferences(
  key: string | null,
  preferences: TableViewPreferences,
  storage?: Pick<Storage, "setItem">,
): void {
  if (key === null) return;
  try {
    (storage ?? window.localStorage).setItem(
      key,
      JSON.stringify({ version: VERSION, ...preferences }),
    );
  } catch {
    // A blocked or full browser store leaves the current view usable in memory.
  }
}

export function clearTableViewPreferences(
  key: string | null,
  storage?: Pick<Storage, "removeItem">,
): void {
  if (key === null) return;
  try {
    (storage ?? window.localStorage).removeItem(key);
  } catch {
    // Resetting the visible table does not depend on access to browser storage.
  }
}
