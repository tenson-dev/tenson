import type { DataTableColumnDefList, DataTableDensity } from "@workspace/ui/blocks/data-table";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  clearTableViewPreferences,
  describeTableViewColumns,
  readTableViewPreferences,
  reconcileTableViewPreferences,
  saveTableViewPreferences,
  type TableViewPreferences,
} from "./table-view-preferences";

interface PreferenceState {
  action: "restore" | "save" | "reset";
  preferences: TableViewPreferences;
}

export function useTableViewPreferences<TData extends object>(
  storageKey: string | null,
  columns: DataTableColumnDefList<TData>,
  defaultDensity: DataTableDensity,
) {
  const descriptors = useMemo(() => describeTableViewColumns(columns), [columns]);
  const defaults = useMemo<TableViewPreferences>(
    () => ({ density: defaultDensity, columnVisibility: {}, columnOrder: [], columnSizing: {} }),
    [defaultDensity],
  );
  const [state, setState] = useState<PreferenceState | null>(null);

  useEffect(() => {
    const preferences = readTableViewPreferences(storageKey);
    if (preferences) {
      // oxlint-disable-next-line react/set-state-in-effect -- The browser snapshot can only be applied after the default SSR markup hydrates.
      setState({ action: "restore", preferences });
    }
  }, [storageKey]);

  useEffect(() => {
    // A reset can update several slices together. Only the final action may reach storage.
    if (state?.action === "save") {
      saveTableViewPreferences(storageKey, state.preferences);
    } else if (state?.action === "reset") {
      clearTableViewPreferences(storageKey);
    }
  }, [state, storageKey]);

  const preferences = useMemo(
    () => reconcileTableViewPreferences(state?.preferences ?? defaults, descriptors),
    [defaults, descriptors, state],
  );

  const updatePreferences = useCallback(
    (updated: (current: TableViewPreferences) => TableViewPreferences) => {
      setState((current) => {
        const previous = reconcileTableViewPreferences(
          current?.preferences ?? defaults,
          descriptors,
        );
        return {
          action: "save",
          preferences: reconcileTableViewPreferences(updated(previous), descriptors),
        };
      });
    },
    [defaults, descriptors],
  );

  const resetPreferences = useCallback(() => {
    setState({ action: "reset", preferences: defaults });
  }, [defaults]);

  return { preferences, resetPreferences, updatePreferences };
}
