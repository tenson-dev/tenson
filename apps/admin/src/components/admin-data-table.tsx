import { useMatch, useRouter } from "@tanstack/react-router";
import {
  DataTable,
  type DataTableProps,
  type DataTableViewCommit,
  type DataTableViewState,
} from "@workspace/ui/blocks/data-table";
import { useCallback, useEffect, useState } from "react";

import type { DashboardSession } from "../lib/auth-bootstrap";
import {
  clearTableViewPreferences,
  getTableViewPreferenceStorageKey,
  readTableViewPreferences,
  saveTableViewPreferences,
} from "../lib/table-view-preferences";

type AdminDataTableProps<TData extends object> = Omit<
  DataTableProps<TData>,
  "onViewStateChange" | "onViewStateCommit" | "viewState"
> & {
  preferenceKey?: string;
  persistPreferences?: boolean;
};

export function AdminDataTable<TData extends object>(props: AdminDataTableProps<TData>) {
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  return router ? <RoutedAdminDataTable {...props} /> : renderForScope(props, "/");
}

function RoutedAdminDataTable<TData extends object>(props: AdminDataTableProps<TData>) {
  const pathname = useMatch({ strict: false, select: (match) => match.pathname });
  const session = useMatch({
    from: "/_dashboard",
    select: (match) => match.context.session,
    shouldThrow: false,
  });
  return renderForScope(props, pathname, session);
}

function renderForScope<TData extends object>(
  { preferenceKey, persistPreferences, ...props }: AdminDataTableProps<TData>,
  pathname: string,
  session?: DashboardSession,
) {
  const tableKey = preferenceKey ?? pathname;
  const storageKey = getTableViewPreferenceStorageKey(tableKey, session, persistPreferences);
  // A different User or Impersonation must mount from defaults before it can restore its own view.
  const scope = JSON.stringify([
    storageKey,
    tableKey,
    session?.userId,
    session?.impersonatedBy != null ? session.sessionId : null,
  ]);
  return <ScopedAdminDataTable {...props} key={scope} storageKey={storageKey} />;
}

function ScopedAdminDataTable<TData extends object>({
  storageKey,
  ...props
}: DataTableProps<TData> & { storageKey: string | null }) {
  const [viewState, setViewState] = useState<DataTableViewState>();
  useEffect(() => {
    const restore = readTableViewPreferences(storageKey);
    if (restore) {
      // oxlint-disable-next-line react/set-state-in-effect -- Browser storage is applied only after the default view hydrates.
      setViewState(restore);
    }
  }, [storageKey]);

  const onViewStateCommit = useCallback(
    (change: DataTableViewCommit) => {
      if (change.type === "reset") clearTableViewPreferences(storageKey);
      else saveTableViewPreferences(storageKey, change.state);
    },
    [storageKey],
  );
  return (
    <DataTable
      {...props}
      onViewStateChange={storageKey === null ? undefined : setViewState}
      onViewStateCommit={storageKey === null ? undefined : onViewStateCommit}
      viewState={viewState}
    />
  );
}
