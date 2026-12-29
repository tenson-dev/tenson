import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { useTranslations } from "use-intl";

import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import { RefreshButton } from "../../../components/feedback/refresh-button";
import {
  DepartmentFilterSidebar,
  useDepartmentTree,
} from "../../../components/table/department-filter-sidebar";
import { rowActionIcons } from "../../../components/table/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission, useAuthz, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import {
  booleanStringFilter,
  defineTableSearch,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table/table-search";

type OnlineSessionItem = ApiComponents["schemas"]["OnlineSessionItem"];

const onlineTableSearch = defineTableSearch({
  sortBy: ["createdAt", "expiresAt", "updatedAt"] as const,
  defaultSortBy: "createdAt",
  filters: {
    keyword: stringFilter,
    deptId: positiveIntFilter,
    impersonatedOnly: booleanStringFilter,
  },
});

type RevokeConfirmAction =
  | { kind: "session"; item: OnlineSessionItem }
  | { kind: "user"; item: OnlineSessionItem };

export const Route = createFileRoute("/_dashboard/monitor/online")({
  validateSearch: onlineTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_ONLINE_LIST),
  component: OnlineSessionsPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.onlineUsers") }],
  }),
});

function OnlineSessionsPage() {
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const authz = useAuthz();
  const canRevokeOnline = useHasPermission(PERMISSIONS.MONITOR_ONLINE_REVOKE);

  const { search, query, tableState, updateSearch } = onlineTableSearch.createControls(
    rawSearch,
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );

  const onlineQuery = $api.useQuery("get", "/api/monitor/online", {
    params: { query },
  });

  const { tree: deptTreeOptions } = useDepartmentTree();
  const revokeConfirm = useConfirmAction<RevokeConfirmAction>();

  const columns: DataTableColumnDefList<OnlineSessionItem> = [
    {
      id: "user",
      header: t("onlineUsers"),
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium whitespace-nowrap">{item.name}</span>
              <span className="text-xs text-muted-foreground">@{item.username}</span>
              {item.isSuperAdmin ? (
                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  {t("superAdmin")}
                </span>
              ) : null}
              {item.isCurrentSession ? (
                <DictBadge variant="info">{t("currentSession")}</DictBadge>
              ) : null}
            </div>
            {item.impersonatedBy ? (
              <DictBadge variant="warning">
                {t("impersonatedBy", {
                  name:
                    item.impersonatedByName ?? item.impersonatedByUsername ?? item.impersonatedBy,
                })}
              </DictBadge>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "deptName",
      header: t("department"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs">{row.original.deptName ?? t("unassigned")}</span>
      ),
    },
    {
      accessorKey: "ipAddress",
      header: t("sourceIp"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.ipAddress ?? "-"}
        </span>
      ),
    },
    {
      accessorKey: "userAgent",
      header: t("clientUserAgent"),
      enableSorting: false,
      cell: ({ row }) => (
        <span
          className="block max-w-[160px] truncate text-xs text-muted-foreground"
          title={row.original.userAgent ?? undefined}
        >
          {row.original.userAgent ?? "-"}
        </span>
      ),
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("signInTime")} />,
      meta: { label: t("signInTime") },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      accessorKey: "expiresAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("expiresAt")} />,
      meta: { label: t("expiresAt") },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.expiresAt)}
        </span>
      ),
    },
    createActionsColumn<OnlineSessionItem>({
      // 同一用户可有多个会话，用页内序号区分，避免把会话标识写进可访问名称。
      rowLabel: ({ original, index }) => `${original.username} (#${index + 1})`,
      header: t("actions"),
      maxInline: 1,
      emptyContent: (row) => {
        const item = row.original;
        if (item.isCurrentSession) {
          return <span className="text-xs text-muted-foreground">{t("inUse")}</span>;
        }
        const canGovern = !item.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        return !canGovern ? (
          <span className="text-xs text-muted-foreground">{t("protected")}</span>
        ) : null;
      },
      actions: (row) => {
        const item = row.original;
        const canGovern = !item.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        if (item.isCurrentSession || !canGovern) {
          return [];
        }
        const isSelfUser = authz?.userId === item.userId;
        return [
          {
            id: "revoke-session",
            label: t("revokeSession"),
            hidden: !canRevokeOnline,
            destructive: true,
            onSelect: (targetRow) =>
              revokeConfirm.request({ kind: "session", item: targetRow.original }),
          },
          {
            id: "revoke-user",
            label: t("revokeAll"),
            menuIcon: rowActionIcons.revokeAll,
            hidden: !canRevokeOnline || isSelfUser,
            destructive: true,
            onSelect: (targetRow) =>
              revokeConfirm.request({ kind: "user", item: targetRow.original }),
          },
        ];
      },
    }),
  ];

  return (
    <AdminPage
      actions={
        <RefreshButton
          onRefresh={() => onlineQuery.refetch()}
          refreshing={onlineQuery.isFetching}
        />
      }
      description={t("onlineDescription")}
      title={t("onlineUsers")}
    >
      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <DepartmentFilterSidebar
          label={t("filterByDepartment")}
          nodes={deptTreeOptions}
          onChange={(deptId) => updateSearch({ page: 1, deptId: deptId ?? undefined })}
          value={search.deptId ?? null}
        />

        <ServerDataTable
          columns={columns}
          data={onlineQuery.data?.items}
          defaultColumnPinning={{ start: [], end: ["actions"] }}
          errorMessage={t("onlineSessionsLoadFailed")}
          filters={
            <label
              className="inline-flex h-8 items-center gap-2 text-xs"
              htmlFor="online-impersonated-only"
            >
              <Checkbox
                checked={search.impersonatedOnly === "true"}
                id="online-impersonated-only"
                onCheckedChange={(checked) =>
                  updateSearch({
                    page: 1,
                    impersonatedOnly: checked === true ? "true" : undefined,
                  })
                }
              />
              {t("impersonationOnly")}
            </label>
          }
          getRowId={(row) => row.sessionId}
          isError={onlineQuery.isError}
          loading={onlineQuery.isPending}
          onRetry={() => void onlineQuery.refetch()}
          searchAriaLabel={t("onlineSearchLabel")}
          searchPlaceholder={t("onlineSearchPlaceholder")}
          tableState={tableState}
          total={onlineQuery.data?.total}
        />
      </div>

      <ConfirmActionDialog
        confirmText={(action) =>
          action.kind === "user" ? t("revokeAllSessions") : t("confirmRevocation")
        }
        controller={revokeConfirm}
        description={(action) =>
          action.kind === "user"
            ? t("confirmRevokeAllSessions", { name: action.item.name })
            : t("confirmRevokeSession", {
                name: action.item.name,
                ip: action.item.ipAddress ?? "-",
              })
        }
        onConfirm={(action, run) => {
          const target = action.item;
          if (action.kind === "session") {
            return run(
              (api) =>
                api.DELETE("/api/monitor/online/sessions/{sessionId}", {
                  params: { path: { sessionId: target.sessionId } },
                }),
              {
                fallbackError: t("sessionRevokeFailed"),
                successMessage: t("sessionRevoked", { name: target.name }),
                invalidateKeys: INVALIDATE_SCOPES.online,
              },
            );
          }

          return run(
            (api) =>
              api.DELETE("/api/monitor/online/users/{userId}/sessions", {
                params: { path: { userId: target.userId } },
              }),
            {
              fallbackError: t("userSessionsRevokeFailed"),
              successMessage: (data) =>
                t("userSessionsRevoked", { name: target.name, count: data?.revokedCount ?? 0 }),
              invalidateKeys: INVALIDATE_SCOPES.online,
            },
          );
        }}
        title={(action) =>
          action.kind === "user" ? t("revokeAllUserSessions") : t("revokeSession")
        }
      />
    </AdminPage>
  );
}
