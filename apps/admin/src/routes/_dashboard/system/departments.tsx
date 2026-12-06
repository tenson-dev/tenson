import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { buildTree, DICT_CODES, flattenTreeWithFilter, PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { DataTableSearchInput, DataTableToolbar } from "@workspace/ui/components/data-table";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import { DictTag } from "../../../components/dict-tag";
import {
  CreateDepartmentDialog,
  type DepartmentItem,
  EditDepartmentDialog,
  MoveDepartmentDialog,
} from "../../../components/system/department-modals";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";

const EMPTY_DEPARTMENTS: DepartmentItem[] = [];
const DEPARTMENT_INVALIDATE_KEYS = [["get", "/api/departments"], ["authz"]] as const;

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
  const departmentsQuery = $api.useQuery("get", "/api/departments");
  const departments = departmentsQuery.data?.items ?? EMPTY_DEPARTMENTS;

  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(() => new Set());
  const [createParentId, setCreateParentId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<DepartmentItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<DepartmentItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DepartmentItem | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteAction = useApiAction();

  const treeOptions = useMemo(() => buildTree(departments), [departments]);
  const visibleRows = useMemo(
    () => flattenTreeWithFilter(departments, collapsedIds, keyword),
    [departments, collapsedIds, keyword],
  );

  const updateKeyword = (value: string) => {
    const nextKeyword = value.trim();
    void navigate({ search: nextKeyword ? { keyword: nextKeyword } : {} });
  };

  const toggleCollapse = (id: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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

      <DataTableToolbar>
        <DataTableSearchInput
          aria-label="搜索部门名称"
          onValueChange={updateKeyword}
          placeholder="搜索部门名称…"
          value={keyword}
        />
        <div className="flex items-center gap-2">
          <Button
            onClick={() => setCollapsedIds(new Set())}
            size="xs"
            type="button"
            variant="outline"
          >
            全部展开
          </Button>
          <Button
            onClick={() => setCollapsedIds(new Set(departments.map((d) => d.id)))}
            size="xs"
            type="button"
            variant="outline"
          >
            全部折叠
          </Button>
        </div>
      </DataTableToolbar>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader className="bg-muted/60 text-xs text-muted-foreground">
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-10 px-4">部门名称</TableHead>
              <TableHead className="h-10 px-4">组织路径 (ltree)</TableHead>
              <TableHead className="h-10 px-4">排序</TableHead>
              <TableHead className="h-10 px-4">状态</TableHead>
              <TableHead className="h-10 px-4">更新时间</TableHead>
              <TableHead className="h-10 px-4 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {departmentsQuery.isPending ? (
              <TableRow>
                <TableCell
                  className="px-4 py-10 text-center text-sm text-muted-foreground"
                  colSpan={6}
                >
                  正在加载组织架构树...
                </TableCell>
              </TableRow>
            ) : visibleRows.length === 0 ? (
              <TableRow>
                <TableCell
                  className="px-4 py-10 text-center text-sm text-muted-foreground"
                  colSpan={6}
                >
                  暂无匹配部门
                </TableCell>
              </TableRow>
            ) : (
              visibleRows.map(({ item: dept, depth, hasChildren }) => {
                const isCollapsed = collapsedIds.has(dept.id) && keyword.trim().length === 0;
                const isRoot = dept.parentId === null;
                return (
                  <TableRow key={dept.id}>
                    <TableCell className="px-4 py-2.5">
                      <div
                        className="flex items-center gap-1.5"
                        style={{ paddingLeft: `${depth * 20}px` }}
                      >
                        {hasChildren ? (
                          <button
                            aria-label={isCollapsed ? "展开子部门" : "折叠子部门"}
                            className="flex size-5 items-center justify-center rounded text-xs text-muted-foreground hover:bg-muted"
                            onClick={() => toggleCollapse(dept.id)}
                            type="button"
                          >
                            {isCollapsed ? "▸" : "▾"}
                          </button>
                        ) : (
                          <span className="inline-block size-5" />
                        )}
                        <span className="font-medium text-foreground">{dept.name}</span>
                        {isRoot ? (
                          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                            根部门
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                      {dept.path}
                    </TableCell>
                    <TableCell className="px-4 py-2.5 text-xs text-muted-foreground">
                      {dept.sortOrder}
                    </TableCell>
                    <TableCell className="px-4 py-2.5">
                      <DictTag code={DICT_CODES.COMMON_STATUS} value={dept.status} />
                    </TableCell>
                    <TableCell className="px-4 py-2.5 text-xs text-muted-foreground">
                      {formatDateTime(dept.updatedAt)}
                    </TableCell>
                    <TableCell aria-label="部门操作" className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-1.5">
                        <Can permission={PERMISSIONS.SYSTEM_DEPT_CREATE}>
                          <Button
                            onClick={() => openCreateModal(dept.id)}
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            新增子部门
                          </Button>
                        </Can>
                        <Can permission={PERMISSIONS.SYSTEM_DEPT_UPDATE}>
                          <Button
                            onClick={() => setEditTarget(dept)}
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            编辑
                          </Button>
                          {!isRoot ? (
                            <Button
                              onClick={() => setMoveTarget(dept)}
                              size="xs"
                              type="button"
                              variant="ghost"
                            >
                              调整上级
                            </Button>
                          ) : null}
                        </Can>
                        <Can permission={PERMISSIONS.SYSTEM_DEPT_DELETE}>
                          {!isRoot ? (
                            <Button
                              onClick={() => {
                                setDeleteTarget(dept);
                                setDeleteOpen(true);
                              }}
                              size="xs"
                              type="button"
                              variant="destructive"
                            >
                              删除
                            </Button>
                          ) : null}
                        </Can>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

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
