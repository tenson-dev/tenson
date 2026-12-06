import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { DICT_CODES, filterTree, PERMISSIONS, type TreeNode } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ButtonGroup } from "@workspace/ui/components/button-group";
import {
  createActionsColumn,
  DataTable,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableSearchInput,
  DataTableToolbar,
  DataTableViewOptions,
  type ExpandedState,
} from "@workspace/ui/components/data-table";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { useDepartmentTree } from "../../../components/department-filter-sidebar";
import { DictTag } from "../../../components/dict-tag";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { AdminPage } from "../../../components/server-data-table";
import {
  CreateDepartmentDialog,
  type DepartmentItem,
  EditDepartmentDialog,
  MoveDepartmentDialog,
} from "../../../components/system/department-modals";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { formatDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";

type DepartmentTreeNode = TreeNode<DepartmentItem>;

export const Route = createFileRoute("/_dashboard/system/departments")({
  validateSearch: (search: Record<string, unknown>): { keyword?: string } => {
    const raw = typeof search.keyword === "string" ? search.keyword.trim() : "";
    return raw.length > 0 ? { keyword: raw } : {};
  },
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_DEPT_LIST),
  component: DepartmentsPage,
});

function DepartmentsPage() {
  const search = Route.useSearch();
  const keyword = search.keyword ?? "";
  const navigate = useNavigate({ from: Route.fullPath });
  const canCreateDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_CREATE);
  const canUpdateDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_UPDATE);
  const canDeleteDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_DELETE);
  const { departments, tree: treeOptions, query: departmentsQuery } = useDepartmentTree();

  const [expanded, setExpanded] = useState<ExpandedState>(true);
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
  const effectiveExpanded: ExpandedState = keyword.trim().length > 0 ? true : expanded;

  const updateKeyword = (value: string) => {
    const nextKeyword = value.trim();
    void navigate({ search: nextKeyword ? { keyword: nextKeyword } : {} });
  };

  const openCreateModal = (defaultParentId: number | null) => {
    setCreateParentId(defaultParentId ?? departments[0]?.id ?? null);
    setCreateOpen(true);
  };

  const columns: DataTableColumnDefList<DepartmentTreeNode> = [
    {
      accessorKey: "name",
      header: "部门名称",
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
                aria-label={isExpanded ? "折叠子部门" : "展开子部门"}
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
                根部门
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "path",
      header: "组织路径 (ltree)",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">{row.original.path}</span>
      ),
    },
    {
      accessorKey: "sortOrder",
      header: "排序",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{row.original.sortOrder}</span>
      ),
    },
    {
      accessorKey: "status",
      header: "状态",
      enableSorting: false,
      cell: ({ row }) => <DictTag code={DICT_CODES.COMMON_STATUS} value={row.original.status} />,
    },
    {
      accessorKey: "updatedAt",
      header: "更新时间",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.updatedAt)}
        </span>
      ),
    },
    createActionsColumn<DepartmentTreeNode>({
      header: "操作",
      maxInline: 2,
      actions: (targetRow) => {
        const dept = targetRow.original;
        const isRoot = dept.parentId === null;
        return [
          {
            id: "create-child",
            label: "新增子部门",
            hidden: !canCreateDept,
            onSelect: () => openCreateModal(dept.id),
          },
          {
            id: "edit",
            label: "编辑",
            hidden: !canUpdateDept,
            onSelect: () => setEditTarget(dept),
          },
          {
            id: "move",
            label: "调整上级",
            hidden: !canUpdateDept || isRoot,
            onSelect: () => setMoveTarget(dept),
          },
          { type: "separator" },
          {
            id: "delete",
            label: "删除",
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
            新增部门
          </Button>
        </Can>
      }
      description={
        <>
          基于 PostgreSQL <code>ltree</code>{" "}
          的无限级组织架构树，支持防循环原子移动与权限快照联动刷新。
        </>
      }
      title="部门管理"
    >
      {departmentsQuery.isError ? (
        <QueryErrorAlert
          message="加载部门树失败，请稍后重试。"
          onRetry={() => void departmentsQuery.refetch()}
        />
      ) : null}

      <DataTable
        columns={columns}
        data={filteredTree}
        enableExpanding
        enablePagination={false}
        enableSorting={false}
        expanded={effectiveExpanded}
        getRowId={(row) => String(row.id)}
        getSubRows={(row) => (row.children.length > 0 ? row.children : undefined)}
        loading={departmentsQuery.isPending}
        onExpandedChange={setExpanded}
      >
        <DataTableToolbar>
          <DataTableSearchInput
            aria-label="搜索部门名称"
            onValueChange={updateKeyword}
            placeholder="搜索部门名称…"
            value={keyword}
          />
          <div className="flex items-center gap-2">
            <ButtonGroup aria-label="组织树展开与折叠">
              <Button onClick={() => setExpanded(true)} type="button" variant="outline">
                全部展开
              </Button>
              <Button onClick={() => setExpanded({})} type="button" variant="outline">
                全部折叠
              </Button>
            </ButtonGroup>
            <DataTableViewOptions />
          </div>
        </DataTableToolbar>

        <DataTableContent />
      </DataTable>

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
        confirmText="确认删除"
        controller={deleteConfirm}
        description={(target) =>
          `确认删除部门「${target.name}」吗？若该部门下存在子部门或关联用户，操作将被拒绝。`
        }
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/departments/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: "删除部门失败",
              successMessage: `已删除部门「${target.name}」`,
              invalidateKeys: INVALIDATE_SCOPES.departments,
            },
          )
        }
        title="删除部门"
      />
    </AdminPage>
  );
}
