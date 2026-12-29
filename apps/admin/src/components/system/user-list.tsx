import { useNavigate } from "@tanstack/react-router";
import type { ApiPaths } from "@tenson/api-client";
import { DICT_CODES, PERMISSIONS, USER_EXPORT_COLUMNS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableSearchInput,
} from "@tenson/ui/blocks/data-table";
import type { DeptTreeNode } from "@tenson/ui/blocks/dept-tree-select";
import { Button } from "@tenson/ui/components/button";
import { memo, type Ref, useState } from "react";
import { useTranslations } from "use-intl";

import { createAdminTranslator } from "../../i18n/messages";
import { useAdminPreferences } from "../../i18n/preferences-provider";
import { useApiAction } from "../../lib/api/api-action";
import { formatApiErrorMessage } from "../../lib/api/api-error";
import { $api } from "../../lib/api/client";
import { useBinaryDownload } from "../../lib/api/file-transfer";
import { useAuthz, useHasPermission } from "../../lib/auth/authz";
import { useAdminDateTime } from "../../lib/i18n/date";
import type { usersTableSearch } from "../../lib/users/table-search";
import { useRegisterAgentPageContext } from "../agent/chat/page-context";
import { Can } from "../auth/can";
import { LogDateRangeFilter } from "../logs/log-date-range-filter";
import { DataTableDictionaryFilter } from "../table/data-table-dictionary-filter";
import { DepartmentFilterSidebar } from "../table/department-filter-sidebar";
import { DictTag } from "../table/dict-tag";
import { rowActionIcons } from "../table/row-action-icons";
import { ServerDataTable, type ServerTableSelectionHandle } from "../table/server-data-table";
import { TableExportButton } from "../table/table-export-button";
import { UserBatchStatusActions } from "./user-batch-status-actions";
import type { UserItem } from "./user-modals";

type UserExportRequest =
  ApiPaths["/api/users/export"]["post"]["requestBody"]["content"]["application/json"];

export type UserConfirmAction =
  | { kind: "status"; user: UserItem }
  | { kind: "reset-mfa"; user: UserItem }
  | { kind: "impersonate"; user: UserItem }
  | { kind: "delete"; user: UserItem };

interface UserListProps {
  controls: ReturnType<typeof usersTableSearch.createControls>;
  selectionRef: Ref<ServerTableSelectionHandle>;
  deptTreeOptions: readonly DeptTreeNode[];
  onEdit: (user: UserItem) => void;
  onManageKeys: (user: UserItem) => void;
  impersonating: boolean;
  onResetPassword: (user: UserItem) => void;
  onRevealPhone: (user: UserItem) => void;
  onConfirm: (action: UserConfirmAction) => void;
}

// 弹窗开关不应重绘所有行。列表自己订阅查询与权限，保存或权限变更后仍会刷新。
export const UserList = memo(function UserList({
  controls,
  selectionRef,
  deptTreeOptions,
  onEdit,
  onManageKeys,
  impersonating,
  onResetPassword,
  onRevealPhone,
  onConfirm,
}: UserListProps) {
  const tSystem = useTranslations("system");
  const credentials = useTranslations("credentials");
  const canDiagnose = useHasPermission(PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE);
  const navigate = useNavigate();
  const canManageKeys = useHasPermission(PERMISSIONS.SYSTEM_USER_MANAGE_API_KEYS);
  const preferences = useAdminPreferences();
  const formatDateTime = useAdminDateTime();
  const authz = useAuthz();
  const unlockAction = useApiAction();
  const canExport = useHasPermission(PERMISSIONS.SYSTEM_USER_EXPORT);
  const canUpdateUser = useHasPermission(PERMISSIONS.SYSTEM_USER_UPDATE);
  const canResetPassword = useHasPermission(PERMISSIONS.SYSTEM_USER_RESET_PASSWORD);
  const canResetMfa = useHasPermission(PERMISSIONS.SYSTEM_USER_RESET_MFA);
  const canImpersonate = useHasPermission(PERMISSIONS.SYSTEM_USER_IMPERSONATE);
  const canDeleteUser = useHasPermission(PERMISSIONS.SYSTEM_USER_DELETE);
  const canMutate = (user: UserItem) => !user.isSuperAdmin || Boolean(authz?.isSuperAdmin);
  const canChangeStatus = (user: UserItem) =>
    canUpdateUser && canMutate(user) && authz?.userId !== user.id;
  const { search, query, tableState, updateSearch } = controls;
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  useRegisterAgentPageContext({
    pageKey: "system.users",
    title: tSystem("users.title"),
    filters: {
      keyword: search.keyword,
      deptId: search.deptId,
      status: search.status,
      startAt: search.startAt,
      endAt: search.endAt,
    },
    selectedIds,
  });
  const usersQuery = $api.useQuery("get", "/api/users", {
    params: { query },
  });
  const loadError = tSystem("users.loadFailed");
  const errorMessage = usersQuery.error
    ? formatApiErrorMessage(usersQuery.error, loadError, {
        locale: preferences.locale,
        translate: createAdminTranslator(preferences),
      })
    : loadError;

  const exportDownload = useBinaryDownload();
  const exportOptions = {
    pageColumns: USER_EXPORT_COLUMNS,
    pending: exportDownload.pending,
    onExport: ({ rows, columns }: Pick<UserExportRequest, "rows" | "columns">) => {
      const { page: _page, pageSize: _pageSize, ...filters } = query;
      return exportDownload.download({
        url: "/api/users/export",
        exportBody: { filters, rows, columns } satisfies UserExportRequest,
        fallbackFileName: tSystem("users.exportFileName"),
        errorPrefix: tSystem("users.exportFailed"),
      });
    },
  };

  const columns: DataTableColumnDefList<UserItem> = [
    {
      accessorKey: "username",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("users.username")} />
      ),
      meta: { label: tSystem("users.username") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 font-medium">
            <span>{row.original.username}</span>
            {row.original.serviceAccount && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {credentials("serviceAccount")}
              </span>
            )}
            {row.original.isSuperAdmin ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {tSystem("users.superAdmin")}
              </span>
            ) : null}
          </div>
          <div className="text-xs text-muted-foreground">{row.original.email}</div>
        </div>
      ),
    },
    {
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("users.displayName")} />
      ),
      meta: { label: tSystem("users.displayName") },
    },
    {
      accessorKey: "phoneMasked",
      header: tSystem("users.phoneMasked"),
      enableSorting: false,
      cell: ({ row }) => {
        const masked = row.original.phoneMasked;
        if (!masked) {
          return <span className="text-xs text-muted-foreground">-</span>;
        }
        return (
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs">{masked}</span>
            <Can permission={PERMISSIONS.SYSTEM_USER_VIEW_PHONE}>
              <Button
                aria-label={tSystem("users.revealPhoneTitle", { name: row.original.username })}
                onClick={() => onRevealPhone(row.original)}
                size="xs"
                type="button"
                variant="ghost"
              >
                {tSystem("common.view")}
              </Button>
            </Can>
          </div>
        );
      },
    },
    {
      accessorKey: "deptName",
      header: tSystem("users.department"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs">{row.original.deptName ?? tSystem("users.unassigned")}</span>
      ),
    },
    {
      id: "roles",
      header: tSystem("users.roles"),
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {row.original.roleNames.length > 0 ? (
            row.original.roleNames.map((name) => (
              <span
                className="inline-flex rounded-md border bg-muted/40 px-1.5 py-0.5 text-[11px]"
                key={name}
              >
                {name}
              </span>
            ))
          ) : (
            <span className="text-xs text-muted-foreground">{tSystem("users.noRoles")}</span>
          )}
        </div>
      ),
    },
    {
      accessorKey: "banned",
      id: "status",
      header: tSystem("common.status"),
      enableSorting: false,
      cell: ({ row }) => (
        <DictTag
          code={DICT_CODES.USER_STATUS}
          value={row.original.banned ? "disabled" : "active"}
        />
      ),
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("common.createdAt")} />
      ),
      meta: { label: tSystem("common.createdAt") },
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    createActionsColumn<UserItem>({
      rowLabel: ({ original }) => original.username,
      header: tSystem("common.actions"),
      maxInline: 1,
      emptyContent: (row) => {
        const user = row.original;
        return !canMutate(user) ? (
          <span className="text-xs text-muted-foreground">{tSystem("common.protected")}</span>
        ) : null;
      },
      actions: (row) => {
        const user = row.original;
        if (!canMutate(user)) {
          return [];
        }
        const isSelf = authz?.userId === user.id;
        return [
          {
            id: "edit",
            label: tSystem("common.edit"),
            hidden: !canUpdateUser,
            onSelect: (targetRow) => onEdit(targetRow.original),
          },
          {
            id: "diagnose",
            label: tSystem("diagnosis.title"),
            menuIcon: rowActionIcons.diagnose,
            hidden: !canDiagnose,
            onSelect: () =>
              void navigate({ to: "/system/access-diagnostics", search: { userId: user.id } }),
          },
          {
            id: "toggle-status",
            label: user.banned ? tSystem("common.enableAction") : tSystem("common.disableAction"),
            menuIcon: user.banned ? rowActionIcons.enable : rowActionIcons.disable,
            hidden: !canChangeStatus(user),
            destructive: !user.banned,
            onSelect: (targetRow) => onConfirm({ kind: "status", user: targetRow.original }),
          },
          {
            id: "api-keys",
            label: credentials("keys"),
            hidden: !canManageKeys || !user.serviceAccount || impersonating,
            onSelect: (targetRow) => onManageKeys(targetRow.original),
          },
          {
            id: "reset-password",
            label: tSystem("users.resetPassword"),
            menuIcon: rowActionIcons.resetPassword,
            hidden: !canResetPassword || user.serviceAccount,
            onSelect: (targetRow) => onResetPassword(targetRow.original),
          },
          {
            id: "reset-mfa",
            label: tSystem("users.resetMfa"),
            hidden: !canResetMfa || isSelf || user.serviceAccount,
            destructive: true,
            onSelect: (targetRow) => onConfirm({ kind: "reset-mfa", user: targetRow.original }),
          },
          {
            id: "unlock-login",
            label: tSystem("users.unlockLogin"),
            hidden: !canResetPassword || user.serviceAccount,
            onSelect: () => {
              void unlockAction.run(
                (api) =>
                  api.POST("/api/users/{id}/unlock-login", { params: { path: { id: user.id } } }),
                {
                  fallbackError: tSystem("users.unlockFailed"),
                  successMessage: tSystem("users.loginUnlocked", { name: user.name }),
                },
              );
            },
          },
          {
            id: "impersonate",
            label: tSystem("users.impersonate"),
            menuIcon: rowActionIcons.impersonate,
            hidden:
              !canImpersonate || user.isSuperAdmin || user.banned || isSelf || user.serviceAccount,
            onSelect: (targetRow) => onConfirm({ kind: "impersonate", user: targetRow.original }),
          },
          { type: "separator" },
          {
            id: "delete",
            label: tSystem("common.delete"),
            menuIcon: rowActionIcons.delete,
            hidden: !canDeleteUser || user.isSuperAdmin || isSelf,
            destructive: true,
            onSelect: (targetRow) => onConfirm({ kind: "delete", user: targetRow.original }),
          },
        ];
      },
    }),
  ];

  return (
    <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
      <DepartmentFilterSidebar
        nodes={deptTreeOptions}
        onChange={(deptId) => updateSearch({ page: 1, deptId: deptId ?? undefined })}
        value={search.deptId ?? null}
      />

      <ServerDataTable
        columns={columns}
        data={usersQuery.data?.items}
        errorMessage={errorMessage}
        filters={
          <>
            <DataTableSearchInput
              aria-label={tSystem("users.phoneSearch")}
              onValueChange={(phone) => updateSearch({ phone, page: 1 })}
              placeholder={tSystem("users.phoneSearchPlaceholder")}
              value={search.phone ?? ""}
            />
            <DataTableDictionaryFilter
              code={DICT_CODES.USER_STATUS}
              columnId="status"
              title={tSystem("common.status")}
            />
            <LogDateRangeFilter
              startAt={search.startAt}
              endAt={search.endAt}
              endBefore={search.endBefore}
              onChange={(patch) => updateSearch({ ...patch, page: 1 })}
            />
          </>
        }
        getRowId={(row) => row.id}
        isError={usersQuery.isError}
        loading={usersQuery.isPending}
        onRetry={() => void usersQuery.refetch()}
        searchAriaLabel={tSystem("users.search")}
        searchPlaceholder={tSystem("users.searchPlaceholder")}
        toolbarActions={
          <Can permission={PERMISSIONS.SYSTEM_USER_EXPORT}>
            <TableExportButton {...exportOptions} rows={{ kind: "filtered" }} />
          </Can>
        }
        selection={
          canExport || canUpdateUser
            ? {
                ref: selectionRef,
                onSelectedRowIdsChange: setSelectedIds,
                canSelect: (user) => canExport || canChangeStatus(user),
                selectRowLabel: (user) => tSystem("users.selectRow", { name: user.username }),
                actions: (selection) => (
                  <>
                    <Can permission={PERMISSIONS.SYSTEM_USER_EXPORT}>
                      <TableExportButton
                        {...exportOptions}
                        rows={{
                          kind: "selected",
                          ids: selection.selectedRows.map((user) => user.id),
                        }}
                      />
                    </Can>
                    <Can permission={PERMISSIONS.SYSTEM_USER_UPDATE}>
                      <UserBatchStatusActions {...selection} canChangeStatus={canChangeStatus} />
                    </Can>
                  </>
                ),
              }
            : undefined
        }
        tableState={tableState}
        total={usersQuery.data?.total}
      />
    </div>
  );
});
