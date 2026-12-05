import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { buildTree, flattenTreeWithFilter, PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import {
  CreateDepartmentDialog,
  type DepartmentItem,
  EditDepartmentDialog,
  MoveDepartmentDialog,
} from "../../../components/system/department-modals";
import { $api, apiFetchClient } from "../../../lib/api";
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
    const ok = await deleteAction.run(
      () =>
        apiFetchClient.DELETE("/api/departments/{id}", {
          params: { path: { id: deleteTarget.id } },
        }),
      {
        fallbackError: "删除部门失败",
        successMessage: `已删除部门「${deleteTarget.name}」`,
        invalidateKeys: DEPARTMENT_INVALIDATE_KEYS,
      },
    );
    if (ok) {
      setDeleteOpen(false);
    }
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <form
          className="flex flex-wrap items-center gap-2"
          key={keyword}
          onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            const value = formData.get("keyword");
            const raw = typeof value === "string" ? value.trim() : "";
            void navigate({ search: raw.length > 0 ? { keyword: raw } : {} });
          }}
        >
          <input
            className="h-9 w-72 rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            defaultValue={keyword}
            name="keyword"
            placeholder="搜索部门名称..."
            type="search"
          />
          <Button size="xs" type="submit" variant="outline">
            搜索
          </Button>
          {keyword ? (
            <Button
              onClick={() => {
                void navigate({ search: {} });
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              清空
            </Button>
          ) : null}
        </form>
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
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full border-collapse text-left text-sm">
          <thead className="border-b bg-muted/60 text-xs font-medium text-muted-foreground">
            <tr>
              <th className="px-4 py-3">部门名称</th>
              <th className="px-4 py-3">组织路径 (ltree)</th>
              <th className="px-4 py-3">排序</th>
              <th className="px-4 py-3">状态</th>
              <th className="px-4 py-3">更新时间</th>
              <th className="px-4 py-3 text-right">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {departmentsQuery.isPending ? (
              <tr>
                <td className="px-4 py-10 text-center text-sm text-muted-foreground" colSpan={6}>
                  正在加载组织架构树...
                </td>
              </tr>
            ) : visibleRows.length === 0 ? (
              <tr>
                <td className="px-4 py-10 text-center text-sm text-muted-foreground" colSpan={6}>
                  暂无匹配部门
                </td>
              </tr>
            ) : (
              visibleRows.map(({ item: dept, depth, hasChildren }) => {
                const isCollapsed = collapsedIds.has(dept.id) && keyword.trim().length === 0;
                const isRoot = dept.parentId === null;
                return (
                  <tr className="transition-colors hover:bg-muted/40" key={dept.id}>
                    <td className="px-4 py-2.5">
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
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                      {dept.path}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground">{dept.sortOrder}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={
                          dept.status === "active"
                            ? "inline-flex rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700"
                            : "inline-flex rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700"
                        }
                      >
                        {dept.status === "active" ? "启用" : "停用"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-muted-foreground">
                      {formatDateTime(dept.updatedAt)}
                    </td>
                    <td aria-label="部门操作" className="px-4 py-2.5">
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
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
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
