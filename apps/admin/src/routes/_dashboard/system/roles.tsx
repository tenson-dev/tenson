import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { buildTree, DICT_CODES, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { useRegisterAgentPageContext } from "../../../components/agent/page-context";
import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { useDepartmentTree } from "../../../components/department-filter-sidebar";
import { DictTag } from "../../../components/dict-tag";
import { rowActionIcons } from "../../../components/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import {
  type PermissionCatalogItem,
  RoleFormDialog,
  type RoleItem,
} from "../../../components/system/role-form-dialog";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { requirePermission, useAuthz, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import { defineTableSearch, enumFilter, stringFilter } from "../../../lib/table-search";

const EMPTY_PERMISSIONS: PermissionCatalogItem[] = [];

const roleStatusFilter = enumFilter(["active", "disabled"] as const);

const rolesTableSearch = defineTableSearch({
  sortBy: ["createdAt", "name", "code", "id"] as const,
  defaultSortBy: "id",
  columnFilters: ["status"],
  filters: {
    keyword: stringFilter,
    status: roleStatusFilter,
  },
});

export const Route = createFileRoute("/_dashboard/system/roles")({
  validateSearch: rolesTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_ROLE_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.roles.title") }],
  }),
  component: RolesPage,
});

function RolesPage() {
  const tSystem = useTranslations("system");
  const tScope = useTranslations("dataScopes");
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const authz = useAuthz();
  const canUpdateRole = useHasPermission(PERMISSIONS.SYSTEM_ROLE_UPDATE);
  const canDeleteRole = useHasPermission(PERMISSIONS.SYSTEM_ROLE_DELETE);
  const { query, tableState } = rolesTableSearch.createControls(rawSearch, (update, replace) => {
    void navigate({ search: update, replace });
  });
  useRegisterAgentPageContext({
    pageKey: "system.roles",
    title: tSystem("roles.title"),
    filters: {
      keyword: rawSearch.keyword,
      status: rawSearch.status,
    },
  });

  const rolesQuery = $api.useQuery("get", "/api/roles", {
    params: { query },
  });

  const permissionsQuery = $api.useQuery("get", "/api/permissions");
  const { tree: deptTreeOptions } = useDepartmentTree();

  const permissions = permissionsQuery.data?.items ?? EMPTY_PERMISSIONS;
  const permissionTree = useMemo(() => buildTree(permissions), [permissions]);
  const heldPermSet = useMemo(() => new Set(authz?.permissions ?? []), [authz]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const deleteConfirm = useConfirmAction<RoleItem>();

  const columns: DataTableColumnDefList<RoleItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("roles.name")} />
      ),
      meta: { label: tSystem("roles.name") },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <span className="font-medium">{row.original.name}</span>
          {row.original.code === SUPER_ADMIN_ROLE_CODE ? (
            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              {tSystem("roles.superAdmin")}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "code",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("roles.code")} />
      ),
      meta: { label: tSystem("roles.code") },
      cell: ({ row }) => <code className="text-xs text-muted-foreground">{row.original.code}</code>,
    },
    {
      accessorKey: "dataScope",
      header: tSystem("roles.scope"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="inline-flex rounded-md border bg-muted/40 px-2 py-0.5 text-xs">
          {tScope(row.original.dataScope)}
          {row.original.dataScope === "CUSTOM" ? ` (${row.original.customDeptIds.length})` : ""}
        </span>
      ),
    },
    {
      id: "permissionCount",
      header: tSystem("roles.permissionCount"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {row.original.code === SUPER_ADMIN_ROLE_CODE
            ? tSystem("roles.allPermissions")
            : tSystem("roles.permissionTotal", { count: row.original.permissionCodes.length })}
        </span>
      ),
    },
    {
      accessorKey: "userCount",
      header: tSystem("roles.assignedUsers"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{row.original.userCount}</span>
      ),
    },
    {
      accessorKey: "status",
      header: tSystem("common.status"),
      enableSorting: false,
      cell: ({ row }) => <DictTag code={DICT_CODES.COMMON_STATUS} value={row.original.status} />,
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
    createActionsColumn<RoleItem>({
      header: tSystem("common.actions"),
      maxInline: 1,
      emptyContent: (row) =>
        row.original.code === SUPER_ADMIN_ROLE_CODE ? (
          <span className="text-xs text-muted-foreground">{tSystem("common.protected")}</span>
        ) : null,
      actions: (row) => {
        if (row.original.code === SUPER_ADMIN_ROLE_CODE) {
          return [];
        }
        return [
          {
            id: "edit",
            label: tSystem("roles.editPermissions"),
            hidden: !canUpdateRole,
            onSelect: (targetRow) => {
              setEditingRole(targetRow.original);
              setDialogOpen(true);
            },
          },
          { type: "separator" },
          {
            id: "delete",
            label: tSystem("common.delete"),
            menuIcon: rowActionIcons.delete,
            hidden: !canDeleteRole,
            destructive: true,
            onSelect: (targetRow) => deleteConfirm.request(targetRow.original),
          },
        ];
      },
    }),
  ];

  return (
    <AdminPage
      actions={
        <Can permission={PERMISSIONS.SYSTEM_ROLE_CREATE}>
          <Button
            onClick={() => {
              setEditingRole(null);
              setDialogOpen(true);
            }}
            size="sm"
          >
            {tSystem("roles.create")}
          </Button>
        </Can>
      }
      description={tSystem("roles.description")}
      title={tSystem("roles.title")}
    >
      <ServerDataTable
        columns={columns}
        data={rolesQuery.data?.items}
        errorMessage={tSystem("roles.loadFailed")}
        filters={
          <DataTableDictionaryFilter
            code={DICT_CODES.COMMON_STATUS}
            columnId="status"
            title={tSystem("common.status")}
          />
        }
        getRowId={(row) => String(row.id)}
        isError={rolesQuery.isError}
        loading={rolesQuery.isPending}
        onRetry={() => void rolesQuery.refetch()}
        searchAriaLabel={tSystem("roles.search")}
        searchPlaceholder={tSystem("roles.searchPlaceholder")}
        tableState={tableState}
        total={rolesQuery.data?.total}
      />

      <RoleFormDialog
        deptTreeOptions={deptTreeOptions}
        editingRole={editingRole}
        heldPermSet={heldPermSet}
        isSuperAdmin={Boolean(authz?.isSuperAdmin)}
        onOpenChange={setDialogOpen}
        open={dialogOpen}
        permissionTree={permissionTree}
      />

      <ConfirmActionDialog
        confirmText={tSystem("common.deleteConfirm")}
        controller={deleteConfirm}
        description={(target) => tSystem("roles.deleteDescription", { name: target.name })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/roles/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: tSystem("roles.deleteFailed"),
              successMessage: tSystem("roles.deleted", { name: target.name }),
              invalidateKeys: INVALIDATE_SCOPES.roles,
            },
          )
        }
        title={tSystem("roles.delete")}
      />
    </AdminPage>
  );
}
