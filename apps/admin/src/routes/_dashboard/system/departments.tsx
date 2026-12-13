import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { DICT_CODES, filterTree, PERMISSIONS, type TreeNode } from "@workspace/shared";
import {
  createActionsColumn,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableSearchInput,
  DataTableToolbar,
  DataTableViewOptions,
  type ExpandedState,
} from "@workspace/ui/blocks/data-table";
import { Button } from "@workspace/ui/components/button";
import { ButtonGroup } from "@workspace/ui/components/button-group";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { AdminDataTable } from "../../../components/admin-data-table";
import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { useDepartmentTree } from "../../../components/department-filter-sidebar";
import { DictTag } from "../../../components/dict-tag";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { rowActionIcons } from "../../../components/row-action-icons";
import { AdminPage } from "../../../components/server-data-table";
import {
  CreateDepartmentDialog,
  type DepartmentItem,
  EditDepartmentDialog,
  MoveDepartmentDialog,
} from "../../../components/system/department-modals";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";

type DepartmentTreeNode = TreeNode<DepartmentItem>;

export const Route = createFileRoute("/_dashboard/system/departments")({
  validateSearch: (search: Record<string, unknown>): { keyword?: string } => {
    const raw = typeof search.keyword === "string" ? search.keyword.trim() : "";
    return raw.length > 0 ? { keyword: raw } : {};
  },
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_DEPT_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.departments.title") }],
  }),
  component: DepartmentsPage,
});

function DepartmentsPage() {
  const tSystem = useTranslations("system");
  const formatDateTime = useAdminDateTime();
  const search = Route.useSearch();
  const keyword = search.keyword ?? "";
  const navigate = useNavigate({ from: Route.fullPath });
  const canCreateDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_CREATE);
  const canUpdateDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_UPDATE);
  const canDeleteDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_DELETE);
  const { departments, tree: treeOptions, query: departmentsQuery } = useDepartmentTree();

  const [treeExpanded, setTreeExpanded] = useState<ExpandedState>(true);
  const [searchExpanded, setSearchExpanded] = useState<ExpandedState>(true);
  const expanded = keyword ? searchExpanded : treeExpanded;
  const setExpanded = keyword ? setSearchExpanded : setTreeExpanded;
  const [createParentId, setCreateParentId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<DepartmentItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<DepartmentItem | null>(null);
  const deleteConfirm = useConfirmAction<DepartmentItem>();

  const filteredTree = useMemo(() => {
    const normalized = keyword.trim().toLowerCase();
    if (!normalized) return treeOptions;
    return filterTree(
      treeOptions,
      (node) =>
        node.name.toLowerCase().includes(normalized) ||
        node.path.toLowerCase().includes(normalized),
    );
  }, [treeOptions, keyword]);

  const updateKeyword = (value: string) => {
    const nextKeyword = value.trim();
    // 新搜索展示全部匹配路径，清空搜索时恢复原树的展开状态。
    if (nextKeyword !== keyword) setSearchExpanded(true);
    void navigate({ search: nextKeyword ? { keyword: nextKeyword } : {} });
  };

  const openCreateModal = (defaultParentId: number | null) => {
    setCreateParentId(defaultParentId ?? departments[0]?.id ?? null);
    setCreateOpen(true);
  };

  const columns: DataTableColumnDefList<DepartmentTreeNode> = [
    {
      accessorKey: "name",
      header: tSystem("departments.name"),
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => {
        const dept = row.original;
        const canExpand = row.getCanExpand();
        const isExpanded = row.getIsExpanded();
        const isRoot = dept.parentId === null;

        return (
          <div className="flex items-center gap-1.5" style={{ paddingLeft: `${row.depth * 20}px` }}>
            {canExpand ? (
              <Button
                aria-expanded={isExpanded}
                aria-label={
                  isExpanded
                    ? tSystem("departments.collapseChildren")
                    : tSystem("departments.expandChildren")
                }
                onClick={(event) => {
                  event.stopPropagation();
                  row.toggleExpanded();
                }}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <HugeiconsIcon
                  aria-hidden
                  className={
                    isExpanded
                      ? "size-3.5 rotate-90 transition-transform duration-150"
                      : "size-3.5 transition-transform duration-150"
                  }
                  icon={ArrowRight01Icon}
                  strokeWidth={2}
                />
              </Button>
            ) : (
              <span className="inline-block size-6 shrink-0" />
            )}
            <span className="font-medium text-foreground">{dept.name}</span>
            {isRoot ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                {tSystem("departments.root")}
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "path",
      header: tSystem("departments.organizationPath"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">{row.original.path}</span>
      ),
    },
    {
      accessorKey: "sortOrder",
      header: tSystem("common.sort"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{row.original.sortOrder}</span>
      ),
    },
    {
      accessorKey: "status",
      header: tSystem("common.status"),
      enableSorting: false,
      cell: ({ row }) => <DictTag code={DICT_CODES.COMMON_STATUS} value={row.original.status} />,
    },
    {
      accessorKey: "updatedAt",
      header: tSystem("common.updatedAt"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.updatedAt)}
        </span>
      ),
    },
    createActionsColumn<DepartmentTreeNode>({
      header: tSystem("common.actions"),
      maxInline: 2,
      actions: (targetRow) => {
        const dept = targetRow.original;
        const isRoot = dept.parentId === null;
        return [
          {
            id: "create-child",
            label: tSystem("departments.addChild"),
            hidden: !canCreateDept,
            onSelect: () => openCreateModal(dept.id),
          },
          {
            id: "edit",
            label: tSystem("common.edit"),
            hidden: !canUpdateDept,
            onSelect: () => setEditTarget(dept),
          },
          {
            id: "move",
            label: tSystem("departments.changeParent"),
            menuIcon: rowActionIcons.changeParent,
            hidden: !canUpdateDept || isRoot,
            onSelect: () => setMoveTarget(dept),
          },
          { type: "separator" },
          {
            id: "delete",
            label: tSystem("common.delete"),
            menuIcon: rowActionIcons.delete,
            hidden: !canDeleteDept || isRoot,
            destructive: true,
            onSelect: () => deleteConfirm.request(dept),
          },
        ];
      },
    }),
  ];

  return (
    <AdminPage
      actions={
        <Can permission={PERMISSIONS.SYSTEM_DEPT_CREATE}>
          <Button onClick={() => openCreateModal(null)} size="sm">
            {tSystem("departments.create")}
          </Button>
        </Can>
      }
      description={tSystem("departments.description")}
      title={tSystem("departments.title")}
    >
      {departmentsQuery.isError ? (
        <QueryErrorAlert
          message={tSystem("departments.loadFailed")}
          onRetry={() => void departmentsQuery.refetch()}
        />
      ) : null}

      <AdminDataTable
        columns={columns}
        data={filteredTree}
        enableExpanding
        enablePagination={false}
        enableSorting={false}
        expanded={expanded}
        tableOptions={{ autoResetExpanded: false }}
        getRowId={(row) => String(row.id)}
        getSubRows={(row) => (row.children.length > 0 ? row.children : undefined)}
        loading={departmentsQuery.isPending}
        onExpandedChange={setExpanded}
      >
        <DataTableToolbar>
          <DataTableSearchInput
            aria-label={tSystem("departments.searchName")}
            onValueChange={updateKeyword}
            placeholder={tSystem("departments.searchPlaceholder")}
            value={keyword}
          />
          <div className="flex items-center gap-2">
            <ButtonGroup aria-label={tSystem("departments.treeControls")}>
              <Button onClick={() => setExpanded(true)} size="sm" type="button" variant="outline">
                {tSystem("departments.expandAll")}
              </Button>
              <Button onClick={() => setExpanded({})} size="sm" type="button" variant="outline">
                {tSystem("departments.collapseAll")}
              </Button>
            </ButtonGroup>
            <DataTableViewOptions />
          </div>
        </DataTableToolbar>

        <DataTableContent />
      </AdminDataTable>

      <CreateDepartmentDialog
        defaultParentId={createParentId}
        onOpenChange={setCreateOpen}
        open={createOpen}
        treeOptions={treeOptions}
      />

      <EditDepartmentDialog onClose={() => setEditTarget(null)} target={editTarget} />

      <MoveDepartmentDialog
        departments={departments}
        onClose={() => setMoveTarget(null)}
        target={moveTarget}
        treeOptions={treeOptions}
      />

      <ConfirmActionDialog
        confirmText={tSystem("common.deleteConfirm")}
        controller={deleteConfirm}
        description={(target) => tSystem("departments.deleteDescription", { name: target.name })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/departments/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: tSystem("departments.deleteFailed"),
              successMessage: tSystem("departments.deleted", { name: target.name }),
              invalidateKeys: INVALIDATE_SCOPES.departments,
            },
          )
        }
        title={tSystem("departments.delete")}
      />
    </AdminPage>
  );
}
