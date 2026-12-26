import { useMatch, useRouter } from "@tanstack/react-router";
import {
  DataTable,
  type DataTableProps,
  type DataTableViewCommit,
  type DataTableViewState,
} from "@tenson/ui/blocks/data-table";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import type { DashboardSession } from "../../lib/auth/auth-bootstrap";
import {
  clearTableViewPreferences,
  getTableViewPreferenceStorageKey,
  readTableViewPreferences,
  saveTableViewPreferences,
} from "../../lib/table/table-view-preferences";

export type AdminTableViewProps = Pick<
  DataTableProps<object>,
  "onViewStateChange" | "onViewStateCommit" | "viewState"
>;

interface AdminTableScopeProps {
  preferenceKey?: string;
  persistPreferences?: boolean;
  children: (view: AdminTableViewProps) => ReactNode;
}

type AdminDataTableProps<TData extends object> = Omit<
  DataTableProps<TData>,
  keyof AdminTableViewProps
> &
  Omit<AdminTableScopeProps, "children">;

export function AdminDataTable<TData extends object>({
  preferenceKey,
  persistPreferences,
  ...props
}: AdminDataTableProps<TData>) {
  return (
    <AdminTableScope preferenceKey={preferenceKey} persistPreferences={persistPreferences}>
      {(view) => <DataTable {...props} {...view} />}
    </AdminTableScope>
  );
}

export function AdminTableScope(props: AdminTableScopeProps) {
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  return router ? <RoutedAdminTableScope {...props} /> : renderForScope(props, "/");
}

function RoutedAdminTableScope(props: AdminTableScopeProps) {
  const pathname = useMatch({ strict: false, select: (match) => match.pathname });
  const session = useMatch({
    from: "/_dashboard",
    select: (match) => match.context.session,
    shouldThrow: false,
  });
  return renderForScope(props, pathname, session);
}

function renderForScope(
  { preferenceKey, persistPreferences, children }: AdminTableScopeProps,
  pathname: string,
  session?: DashboardSession,
) {
  const tableKey = preferenceKey ?? pathname;
  const storageKey = getTableViewPreferenceStorageKey(tableKey, session, persistPreferences);
  // 视图按 User 保存，勾选和未确认的操作只属于当前 Session。
  const scope = JSON.stringify([
    storageKey,
    tableKey,
    session?.userId,
    session?.impersonatedBy,
    session?.sessionId,
  ]);
  return (
    <ScopedAdminTable key={scope} storageKey={storageKey}>
      {children}
    </ScopedAdminTable>
  );
}

function ScopedAdminTable({
  storageKey,
  children,
}: Pick<AdminTableScopeProps, "children"> & { storageKey: string | null }) {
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
  return children({
    onViewStateChange: storageKey === null ? undefined : setViewState,
    onViewStateCommit: storageKey === null ? undefined : onViewStateCommit,
    viewState,
  });
}
