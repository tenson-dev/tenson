import { stateSlicesEqual } from "@tanstack/react-table";
import {
  type DataTableColumnDefList,
  type DataTableDensity,
  useDataTable,
} from "@workspace/ui/blocks/data-table";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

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
        const next = reconcileTableViewPreferences(updated(previous), descriptors);
        return stateSlicesEqual(previous, next) ? current : { action: "save", preferences: next };
      });
    },
    [defaults, descriptors],
  );

  const resetPreferences = useCallback(() => {
    setState({ action: "reset", preferences: defaults });
  }, [defaults]);

  return { preferences, resetPreferences, state, updatePreferences };
}

export function PersistTableViewPreferences({
  preferences,
  state,
  storageKey,
}: {
  preferences: TableViewPreferences;
  state: PreferenceState | null;
  storageKey: string | null;
}) {
  const { table } = useDataTable();
  const resizing = table.atoms.columnResizing;
  const subscribe = useCallback(
    (notify: () => void) => resizing.subscribe(notify).unsubscribe,
    [resizing],
  );
  const isResizing = useSyncExternalStore(
    subscribe,
    () => resizing.get().isResizingColumn !== false,
    () => false,
  );
  const applied = useRef({ preferences, state });

  useEffect(() => {
    // TanStack publishes the final width before releasing the resize state.
    if (state === applied.current.state || (state?.action === "save" && isResizing)) return;

    if (state?.action === "save" && !stateSlicesEqual(preferences, applied.current.preferences)) {
      saveTableViewPreferences(storageKey, preferences);
    } else if (state?.action === "reset") {
      clearTableViewPreferences(storageKey);
    }
    applied.current = { preferences, state };
  }, [isResizing, preferences, state, storageKey]);

  return null;
}
