import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { buildDeptTree, DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { type FormEvent, useMemo, useState } from "react";
import { toast } from "sonner";

import { Can } from "../../../components/can";
import { $api, apiFetchClient } from "../../../lib/api";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";

type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const EMPTY_DEPARTMENTS: DepartmentItem[] = [];

interface DepartmentTreeRow {
  dept: DepartmentItem;
  depth: number;
  hasChildren: boolean;
}

function isDescendantOrSelf(candidatePath: string, ancestorPath: string): boolean {
  return candidatePath === ancestorPath || candidatePath.startsWith(`${ancestorPath}.`);
}

function flattenDepartmentTree(
  items: readonly DepartmentItem[],
  collapsedIds: ReadonlySet<number>,
  keyword: string,
): DepartmentTreeRow[] {
  const trimmed = keyword.trim().toLowerCase();
  const byId = new Map<number, DepartmentItem>();
  const childrenMap = new Map<number | null, DepartmentItem[]>();

  for (const item of items) {
    byId.set(item.id, item);
    const parentKey =
      item.parentId !== null && items.some((other) => other.id === item.parentId)
        ? item.parentId
        : null;
    const list = childrenMap.get(parentKey);
    if (list) {
      list.push(item);
    } else {
      childrenMap.set(parentKey, [item]);
    }
  }

  const matchedIds = new Set<number>();
  if (trimmed) {
    for (const item of items) {
      if (item.name.toLowerCase().includes(trimmed)) {
        matchedIds.add(item.id);
        let parentId = item.parentId;
        while (parentId !== null) {
          matchedIds.add(parentId);
          parentId = byId.get(parentId)?.parentId ?? null;
        }
      }
    }
  }

  const rows: DepartmentTreeRow[] = [];
  const walk = (parentId: number | null, depth: number) => {
    const children = childrenMap.get(parentId) ?? [];
    for (const dept of children) {
      if (trimmed && !matchedIds.has(dept.id)) continue;
      const grandChildren = childrenMap.get(dept.id) ?? [];
      const hasChildren = grandChildren.length > 0;
      rows.push({ dept, depth, hasChildren });
      if (hasChildren && (trimmed || !collapsedIds.has(dept.id))) {
        walk(dept.id, depth + 1);
      }
    }
  };

  walk(null, 0);
  return rows;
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
  const queryClient = useQueryClient();
  const departmentsQuery = $api.useQuery("get", "/api/departments");
  const departments = departmentsQuery.data?.items ?? EMPTY_DEPARTMENTS;

  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(() => new Set());

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createParentId, setCreateParentId] = useState<number | null>(null);
  const [createName, setCreateName] = useState("");
  const [createSortOrder, setCreateSortOrder] = useState("0");
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Edit modal state
  const [editTarget, setEditTarget] = useState<DepartmentItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editSortOrder, setEditSortOrder] = useState("0");
  const [editStatus, setEditStatus] = useState<"active" | "disabled">("active");
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Move modal state
  const [moveTarget, setMoveTarget] = useState<DepartmentItem | null>(null);
  const [moveParentId, setMoveParentId] = useState<number | null>(null);
  const [moveSubmitting, setMoveSubmitting] = useState(false);

  // Delete confirm dialog state
  const [deleteTarget, setDeleteTarget] = useState<DepartmentItem | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);

  const treeOptions = useMemo(() => buildDeptTree(departments), [departments]);
  const visibleRows = useMemo(
    () => flattenDepartmentTree(departments, collapsedIds, keyword),
    [departments, collapsedIds, keyword],
  );

  const moveDisabledIds = useMemo(() => {
    if (!moveTarget) return new Set<number>();
    const set = new Set<number>();
    for (const dept of departments) {
      if (isDescendantOrSelf(dept.path, moveTarget.path)) {
        set.add(dept.id);
      }
    }
    return set;
  }, [departments, moveTarget]);

  const invalidateDepartments = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["get", "/api/departments"] }),
      queryClient.invalidateQueries({ queryKey: ["authz"] }),
    ]);
  };

  const toggleCollapse = (id: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const openCreateModal = (defaultParentId: number | null) => {
    setCreateParentId(defaultParentId ?? departments[0]?.id ?? null);
    setCreateName("");
    setCreateSortOrder("0");
    setCreateOpen(true);
  };

  const openEditModal = (dept: DepartmentItem) => {
    setEditTarget(dept);
    setEditName(dept.name);
    setEditSortOrder(String(dept.sortOrder));
    setEditStatus(dept.status);
  };

  const openMoveModal = (dept: DepartmentItem) => {
    setMoveTarget(dept);
    setMoveParentId(dept.parentId);
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!createParentId) {
      toast.error("请选择上级部门");
      return;
    }
    setCreateSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.POST("/api/departments", {
        body: {
          parentId: createParentId,
          name: createName.trim(),
          sortOrder: Number(createSortOrder) || 0,
          status: "active",
        },
      });
      if (!response.ok) {
        toast.error(error?.message || "新增部门失败");
        return;
      }
      toast.success("部门创建成功");
      setCreateOpen(false);
      await invalidateDepartments();
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editTarget) return;
    setEditSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.PATCH("/api/departments/{id}", {
        params: { path: { id: editTarget.id } },
        body: {
          name: editName.trim(),
          sortOrder: Number(editSortOrder) || 0,
          status: editStatus,
        },
      });
      if (!response.ok) {
        toast.error(error?.message || "更新部门失败");
        return;
      }
      toast.success("部门已更新");
      setEditTarget(null);
      await invalidateDepartments();
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleMove = async (event: FormEvent) => {
    event.preventDefault();
    if (!moveTarget || !moveParentId) {
      toast.error("请选择新的上级部门");
      return;
    }
    setMoveSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.POST("/api/departments/{id}/move", {
        params: { path: { id: moveTarget.id } },
        body: { targetParentId: moveParentId },
      });
      if (!response.ok) {
        toast.error(error?.message || "调整上级部门失败");
        return;
      }
      toast.success("部门移动成功，子树路径与权限快照已同步刷新");
      setMoveTarget(null);
      await invalidateDepartments();
    } finally {
      setMoveSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.DELETE("/api/departments/{id}", {
        params: { path: { id: deleteTarget.id } },
      });
      if (!response.ok) {
        toast.error(error?.message || "删除部门失败");
        return;
      }
      toast.success(`已删除部门「${deleteTarget.name}」`);
      setDeleteTarget(null);
      await invalidateDepartments();
    } finally {
      setDeleteSubmitting(false);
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
              visibleRows.map(({ dept, depth, hasChildren }) => {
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
                          <span className="inline-block size-5 shrink-0" />
                        )}
                        <span className="font-medium">{dept.name}</span>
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
                    <td className="px-4 py-2.5 text-xs">{dept.sortOrder}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={
                          dept.status === "active"
                            ? "inline-flex rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700"
                            : "inline-flex rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-700"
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
                            onClick={() => openEditModal(dept)}
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            编辑
                          </Button>
                          {!isRoot ? (
                            <Button
                              onClick={() => openMoveModal(dept)}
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
                              onClick={() => setDeleteTarget(dept)}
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

      <Dialog onOpenChange={setCreateOpen} open={createOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>新增部门</DialogTitle>
            <DialogDescription>
              选择上级部门并填写名称，系统将自动计算并写入 ltree 组织路径。
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              void handleCreate(event);
            }}
          >
            <div className="space-y-1.5">
              <div className="text-sm font-medium">上级部门</div>
              <DeptTreeSelect
                mode="single"
                nodes={treeOptions}
                onChange={setCreateParentId}
                value={createParentId}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dept-create-name">
                部门名称
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                id="dept-create-name"
                onChange={(event) => setCreateName(event.target.value)}
                placeholder="例如：华东研发部"
                required
                value={createName}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dept-create-sort">
                排序值（越小越靠前）
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                id="dept-create-sort"
                min={0}
                onChange={(event) => setCreateSortOrder(event.target.value)}
                type="number"
                value={createSortOrder}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => setCreateOpen(false)}
                size="sm"
                type="button"
                variant="outline"
              >
                取消
              </Button>
              <Button disabled={createSubmitting} size="sm" type="submit">
                {createSubmitting ? "提交中..." : "确认新增"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setEditTarget(null);
        }}
        open={Boolean(editTarget)}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{`编辑部门：${editTarget?.name ?? ""}`}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              void handleEdit(event);
            }}
          >
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dept-edit-name">
                部门名称
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                id="dept-edit-name"
                onChange={(event) => setEditName(event.target.value)}
                required
                value={editName}
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dept-edit-sort">
                排序值
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                id="dept-edit-sort"
                min={0}
                onChange={(event) => setEditSortOrder(event.target.value)}
                type="number"
                value={editSortOrder}
              />
            </div>
            {editTarget?.parentId !== null ? (
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="dept-edit-status">
                  状态
                </label>
                <select
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="dept-edit-status"
                  onChange={(event) => setEditStatus(event.target.value as "active" | "disabled")}
                  value={editStatus}
                >
                  <option value="active">启用</option>
                  <option value="disabled">停用</option>
                </select>
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setEditTarget(null)} size="sm" type="button" variant="outline">
                取消
              </Button>
              <Button disabled={editSubmitting} size="sm" type="submit">
                {editSubmitting ? "保存中..." : "保存修改"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setMoveTarget(null);
        }}
        open={Boolean(moveTarget)}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{`调整上级部门：${moveTarget?.name ?? ""}`}</DialogTitle>
            <DialogDescription>
              选择新的上级部门（自身及全部后代节点已禁用，防止形成循环引用）。
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              void handleMove(event);
            }}
          >
            <DeptTreeSelect
              disabledIds={moveDisabledIds}
              mode="single"
              nodes={treeOptions}
              onChange={setMoveParentId}
              value={moveParentId}
            />
            <div className="flex justify-end gap-2">
              <Button onClick={() => setMoveTarget(null)} size="sm" type="button" variant="outline">
                取消
              </Button>
              <Button disabled={moveSubmitting} size="sm" type="submit">
                {moveSubmitting ? "移动中..." : "确认移动"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        confirmText="确认删除"
        description={
          deleteTarget
            ? `确认删除部门「${deleteTarget.name}」吗？若该部门下存在子部门或关联用户，操作将被拒绝。`
            : undefined
        }
        loading={deleteSubmitting}
        onConfirm={handleConfirmDelete}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null);
        }}
        open={Boolean(deleteTarget)}
        title="删除部门"
        variant="destructive"
      />
    </div>
  );
}
