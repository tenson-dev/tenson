import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES, isLtreeDescendantOrEqual } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { type SubmitEvent, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { DictSelect } from "../dict-tag";

export type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const DEPARTMENT_INVALIDATE_KEYS = [["get", "/api/departments"], ["authz"]] as const;

export function CreateDepartmentDialog({
  open,
  defaultParentId,
  treeOptions,
  onOpenChange,
}: {
  open: boolean;
  defaultParentId: number | null;
  treeOptions: readonly DeptTreeNode[];
  onOpenChange: (open: boolean) => void;
}) {
  const [parentId, setParentId] = useState<number | null>(defaultParentId);
  const [name, setName] = useState("");
  const [sortOrder, setSortOrder] = useState("0");
  const action = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!parentId) {
      toast.error("请选择上级部门");
      return;
    }
    const ok = await action.run(
      ({ idempotencyKey }) =>
        apiFetchClient.POST("/api/departments", {
          headers: { "Idempotency-Key": idempotencyKey },
          body: {
            parentId,
            name: name.trim(),
            sortOrder: Number.parseInt(sortOrder, 10) || 0,
            status: "active",
          },
        }),
      {
        fallbackError: "新增部门失败",
        successMessage: "部门创建成功",
        invalidateKeys: DEPARTMENT_INVALIDATE_KEYS,
      },
    );
    if (ok && mountedRef.current) {
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!action.pending) onOpenChange(nextOpen);
      }}
      open={open}
    >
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
            void handleSubmit(event);
          }}
        >
          <div className="space-y-1.5">
            <div className="text-sm font-medium">上级部门</div>
            <DeptTreeSelect
              mode="single"
              nodes={treeOptions}
              onChange={setParentId}
              value={parentId}
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="dept-create-name">
              部门名称
            </label>
            <input
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              id="dept-create-name"
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：华东研发部"
              required
              value={name}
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
              onChange={(event) => setSortOrder(event.target.value)}
              type="number"
              value={sortOrder}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              disabled={action.pending}
              onClick={() => onOpenChange(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={action.pending} size="sm" type="submit">
              {action.pending ? "提交中..." : "确认新增"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditDepartmentDialog({
  target,
  onClose,
}: {
  target: DepartmentItem | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(target?.name ?? "");
  const [sortOrder, setSortOrder] = useState(String(target?.sortOrder ?? 0));
  const [status, setStatus] = useState<"active" | "disabled">(target?.status ?? "active");
  const action = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!target) return;
    const ok = await action.run(
      ({ idempotencyKey }) =>
        apiFetchClient.PATCH("/api/departments/{id}", {
          headers: { "Idempotency-Key": idempotencyKey },
          params: { path: { id: target.id } },
          body: {
            name: name.trim(),
            sortOrder: Number.parseInt(sortOrder, 10) || 0,
            ...(target.parentId !== null ? { status } : {}),
          },
        }),
      {
        fallbackError: "更新部门失败",
        successMessage: "部门信息已更新",
        invalidateKeys: DEPARTMENT_INVALIDATE_KEYS,
      },
    );
    if (ok && mountedRef.current) {
      onClose();
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !action.pending) onClose();
      }}
      open={Boolean(target)}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{`编辑部门：${target?.name ?? ""}`}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className="space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="dept-edit-name">
              部门名称
            </label>
            <input
              className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              id="dept-edit-name"
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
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
              onChange={(event) => setSortOrder(event.target.value)}
              type="number"
              value={sortOrder}
            />
          </div>
          {target?.parentId !== null ? (
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="dept-edit-status">
                状态
              </label>
              <DictSelect
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                code={DICT_CODES.COMMON_STATUS}
                id="dept-edit-status"
                onChange={(nextStatus) => {
                  if (nextStatus === "active" || nextStatus === "disabled") {
                    setStatus(nextStatus);
                  }
                }}
                value={status}
              />
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              disabled={action.pending}
              onClick={onClose}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={action.pending} size="sm" type="submit">
              {action.pending ? "保存中..." : "保存修改"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MoveDepartmentDialog({
  target,
  departments,
  treeOptions,
  onClose,
}: {
  target: DepartmentItem | null;
  departments: readonly DepartmentItem[];
  treeOptions: readonly DeptTreeNode[];
  onClose: () => void;
}) {
  const [targetParentId, setTargetParentId] = useState<number | null>(target?.parentId ?? null);
  const action = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const disabledIds = useMemo(() => {
    if (!target) return new Set<number>();
    const set = new Set<number>();
    for (const dept of departments) {
      if (isLtreeDescendantOrEqual(dept.path, target.path)) {
        set.add(dept.id);
      }
    }
    return set;
  }, [departments, target]);

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!target || !targetParentId) {
      toast.error("请选择新的上级部门");
      return;
    }
    const ok = await action.run(
      ({ idempotencyKey }) =>
        apiFetchClient.POST("/api/departments/{id}/move", {
          headers: { "Idempotency-Key": idempotencyKey },
          params: { path: { id: target.id } },
          body: { targetParentId },
        }),
      {
        fallbackError: "移动部门失败",
        successMessage: "部门移动成功，子树路径与权限快照已同步刷新",
        invalidateKeys: DEPARTMENT_INVALIDATE_KEYS,
      },
    );
    if (ok && mountedRef.current) {
      onClose();
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !action.pending) onClose();
      }}
      open={Boolean(target)}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{`调整上级部门：${target?.name ?? ""}`}</DialogTitle>
          <DialogDescription>
            选择新的上级部门（自身及全部后代节点已禁用，防止形成循环引用）。
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <DeptTreeSelect
            disabledIds={disabledIds}
            mode="single"
            nodes={treeOptions}
            onChange={setTargetParentId}
            value={targetParentId}
          />
          <div className="flex justify-end gap-2">
            <Button
              disabled={action.pending}
              onClick={onClose}
              size="sm"
              type="button"
              variant="outline"
            >
              取消
            </Button>
            <Button disabled={action.pending} size="sm" type="submit">
              {action.pending ? "移动中..." : "确认移动"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
