import { ArrowRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { buildTree, DICT_CODES, PERMISSIONS, type TreeNode } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ButtonGroup } from "@workspace/ui/components/button-group";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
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
import { DictTag } from "../../../components/dict-tag";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import {
  CreateDepartmentDialog,
  type DepartmentItem,
  EditDepartmentDialog,
  MoveDepartmentDialog,
} from "../../../components/system/department-modals";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard, useHasPermission } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";

type DepartmentTreeNode = TreeNode<DepartmentItem>;

const EMPTY_DEPARTMENTS: DepartmentItem[] = [];
const DEPARTMENT_INVALIDATE_KEYS = [["get", "/api/departments"], ["authz"]] as const;

function filterDepartmentTree(
  nodes: readonly DepartmentTreeNode[],
  rawKeyword: string,
): DepartmentTreeNode[] {
  const normalized = rawKeyword.trim().toLowerCase();
  if (!normalized) return [...nodes];

  const filtered: DepartmentTreeNode[] = [];
  for (const node of nodes) {
    const matchedChildren = filterDepartmentTree(node.children, normalized);
    const selfMatched =
      node.name.toLowerCase().includes(normalized) || node.path.toLowerCase().includes(normalized);
    if (selfMatched || matchedChildren.length > 0) {
      filtered.push({
        ...node,
        children: matchedChildren,
      });
    }
  }
  return filtered;
}

export const Route = createFileRoute("/_dashboard/system/departments")({
  validateSearch: (search: Record<string, unknown>): { keyword?: string } => {
    const raw = typeof search.keyword === "string" ? search.keyword.trim() : "";
    return raw.length > 0 ? { keyword: raw } : {};
  },
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.SYSTEM_DEPT_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: DepartmentsPage,
});

function DepartmentsPage() {
  const search = Route.useSearch();
  const keyword = search.keyword ?? "";
  const navigate = useNavigate({ from: Route.fullPath });
  const canCreateDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_CREATE);
  const canUpdateDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_UPDATE);
  const canDeleteDept = useHasPermission(PERMISSIONS.SYSTEM_DEPT_DELETE);
  const departmentsQuery = $api.useQuery("get", "/api/departments");
  const departments = departmentsQuery.data?.items ?? EMPTY_DEPARTMENTS;

  const [expanded, setExpanded] = useState<ExpandedState>(true);
  const [createParentId, setCreateParentId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<DepartmentItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<DepartmentItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DepartmentItem | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteAction = useApiAction();

  const treeOptions = useMemo(() => buildTree(departments), [departments]);
  const filteredTree = useMemo(
    () => filterDepartmentTree(treeOptions, keyword),
    [treeOptions, keyword],
  );
  const effectiveExpanded: ExpandedState = keyword.trim().length > 0 ? true : expanded;

  const updateKeyword = (value: string) => {
    const nextKeyword = value.trim();
    void navigate({ search: nextKeyword ? { keyword: nextKeyword } : {} });
  };

  const openCreateModal = (defaultParentId: number | null) => {
    setCreateParentId(defaultParentId ?? departments[0]?.id ?? null);
    setCreateOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    await deleteAction.run(
      (api) =>
        api.DELETE("/api/departments/{id}", {
          params: { path: { id: deleteTarget.id } },
        }),
      {
        fallbackError: "删除部门失败",
        successMessage: `已删除部门「${deleteTarget.name}」`,
        invalidateKeys: DEPARTMENT_INVALIDATE_KEYS,
        onSuccess: () => setDeleteOpen(false),
      },
    );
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
            onSelect: () => {
              setDeleteTarget(dept);
              setDeleteOpen(true);
            },
          },
        ];
      },
    }),
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">部门管理</h1>
          <p className="text-xs text-muted-foreground">
            基于 PostgreSQL <code>ltree</code>{" "}
            的无限级组织架构树，支持防循环原子移动与权限快照联动刷新。
          </p>
        </div>

        <Can permission={PERMISSIONS.SYSTEM_DEPT_CREATE}>
          <Button onClick={() => openCreateModal(null)} size="sm">
            新增部门
          </Button>
        </Can>
      </div>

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
        key={createOpen ? `create-${createParentId ?? 0}` : "create-closed"}
        onOpenChange={setCreateOpen}
        open={createOpen}
        treeOptions={treeOptions}
      />

      <EditDepartmentDialog
        key={editTarget ? `edit-${editTarget.id}` : "edit-closed"}
        onClose={() => setEditTarget(null)}
        target={editTarget}
      />

      <MoveDepartmentDialog
        departments={departments}
        key={moveTarget ? `move-${moveTarget.id}` : "move-closed"}
        onClose={() => setMoveTarget(null)}
        target={moveTarget}
        treeOptions={treeOptions}
      />

      <ConfirmDialog
        confirmText="确认删除"
        description={
          deleteTarget
            ? `确认删除部门「${deleteTarget.name}」吗？若该部门下存在子部门或关联用户，操作将被拒绝。`
            : undefined
        }
        loading={deleteAction.pending}
        onConfirm={handleConfirmDelete}
        onOpenChange={setDeleteOpen}
        open={deleteOpen}
        title="删除部门"
        variant="destructive"
      />
    </div>
  );
}
