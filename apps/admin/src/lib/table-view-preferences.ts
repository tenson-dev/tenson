import type { DataTableViewState } from "@workspace/ui/blocks/data-table";
import { z } from "zod";

import type { DashboardSession } from "./auth-bootstrap";

const VERSION = 1;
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
): DataTableViewState | null {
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
  preferences: DataTableViewState,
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
