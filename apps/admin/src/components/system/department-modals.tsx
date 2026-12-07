import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES, isLtreeDescendantOrEqual } from "@workspace/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import { Input } from "@workspace/ui/components/input";
import { NumberInput } from "@workspace/ui/components/number-input";
import { toast } from "@workspace/ui/components/toast";
import { useMemo, useState } from "react";

import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import {
  DEPARTMENT_SORT_ORDER_MAX,
  INTEGER_NUMBER_FORMAT,
  normalizeSortOrder,
  useSyncedNumberInput,
} from "../../lib/sort-order";
import { DictSelect } from "../dict-tag";
import { FormDialog } from "../form-dialog";

export type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

export interface CreateDepartmentDialogProps {
  open: boolean;
  defaultParentId: number | null;
  treeOptions: readonly DeptTreeNode[];
  onOpenChange: (open: boolean) => void;
}

export function CreateDepartmentDialog(props: CreateDepartmentDialogProps) {
  if (!props.open) return null;
  return <CreateDepartmentDialogBody {...props} key={`create-${props.defaultParentId ?? 0}`} />;
}

function CreateDepartmentDialogBody({
  open,
  defaultParentId,
  treeOptions,
  onOpenChange,
}: CreateDepartmentDialogProps) {
  const [parentId, setParentId] = useState<number | null>(defaultParentId);
  const [name, setName] = useState("");
  const sortOrder = useSyncedNumberInput(0);
  const action = useApiAction();

  const handleSubmit = async () => {
    if (!parentId) {
      toast.error("请选择上级部门");
      return;
    }
    await action.run(
      (api) =>
        api.POST("/api/departments", {
          body: {
            parentId,
            name: name.trim(),
            sortOrder: normalizeSortOrder(sortOrder.latestRef.current, DEPARTMENT_SORT_ORDER_MAX),
            status: "active",
          },
        }),
      {
        fallbackError: "新增部门失败",
        successMessage: "部门创建成功",
        invalidateKeys: INVALIDATE_SCOPES.departments,
        onSuccess: () => onOpenChange(false),
      },
    );
  };

  return (
    <FormDialog
      contentClassName="max-h-[85vh] overflow-y-auto sm:max-w-lg"
      description="选择上级部门并填写名称，系统将自动计算并写入 ltree 组织路径。"
      onOpenChange={onOpenChange}
      onSubmit={handleSubmit}
      open={open}
      pending={action.pending}
      submitLabel="确认新增"
      submitPendingLabel="提交中..."
      title="新增部门"
    >
      <div className="space-y-1.5">
        <div className="text-sm font-medium">上级部门</div>
        <DeptTreeSelect mode="single" nodes={treeOptions} onChange={setParentId} value={parentId} />
      </div>
      <div className="space-y-1.5">
        <label className="block text-sm font-medium" htmlFor="dept-create-name">
          部门名称
        </label>
        <Input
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
        <NumberInput
          controls="stacked"
          format={INTEGER_NUMBER_FORMAT}
          inputId="dept-create-sort"
          max={DEPARTMENT_SORT_ORDER_MAX}
          min={0}
          onValueChange={sortOrder.onValueChange}
          smallStep={1}
          value={sortOrder.value}
        />
      </div>
    </FormDialog>
  );
}

export interface EditDepartmentDialogProps {
  target: DepartmentItem | null;
  onClose: () => void;
}

export function EditDepartmentDialog(props: EditDepartmentDialogProps) {
  if (!props.target) return null;
  return (
    <EditDepartmentDialogBody key={props.target.id} onClose={props.onClose} target={props.target} />
  );
}

function EditDepartmentDialogBody({
  target,
  onClose,
}: {
  target: DepartmentItem;
  onClose: () => void;
}) {
  const [name, setName] = useState(target.name);
  const sortOrder = useSyncedNumberInput(target.sortOrder);
  const [status, setStatus] = useState<"active" | "disabled">(target.status);
  const action = useApiAction();

  const handleSubmit = async () => {
    await action.run(
      (api) =>
        api.PATCH("/api/departments/{id}", {
          params: { path: { id: target.id } },
          body: {
            name: name.trim(),
            sortOrder: normalizeSortOrder(sortOrder.latestRef.current, DEPARTMENT_SORT_ORDER_MAX),
            ...(target.parentId !== null ? { status } : {}),
          },
        }),
      {
        fallbackError: "更新部门失败",
        successMessage: "部门信息已更新",
        invalidateKeys: INVALIDATE_SCOPES.departments,
        onSuccess: onClose,
      },
    );
  };

  return (
    <FormDialog
      contentClassName="max-h-[85vh] overflow-y-auto sm:max-w-lg"
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={handleSubmit}
      open
      pending={action.pending}
      submitLabel="保存修改"
      title={`编辑部门：${target.name}`}
    >
      <div className="space-y-1.5">
        <label className="block text-sm font-medium" htmlFor="dept-edit-name">
          部门名称
        </label>
        <Input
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
        <NumberInput
          controls="stacked"
          format={INTEGER_NUMBER_FORMAT}
          inputId="dept-edit-sort"
          max={DEPARTMENT_SORT_ORDER_MAX}
          min={0}
          onValueChange={sortOrder.onValueChange}
          smallStep={1}
          value={sortOrder.value}
        />
      </div>
      {target.parentId !== null ? (
        <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor="dept-edit-status">
            状态
          </label>
          <DictSelect
            className="text-sm"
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
    </FormDialog>
  );
}

export interface MoveDepartmentDialogProps {
  target: DepartmentItem | null;
  departments: readonly DepartmentItem[];
  treeOptions: readonly DeptTreeNode[];
  onClose: () => void;
}

export function MoveDepartmentDialog(props: MoveDepartmentDialogProps) {
  if (!props.target) return null;
  return (
    <MoveDepartmentDialogBody
      departments={props.departments}
      key={props.target.id}
      onClose={props.onClose}
      target={props.target}
      treeOptions={props.treeOptions}
    />
  );
}

function MoveDepartmentDialogBody({
  target,
  departments,
  treeOptions,
  onClose,
}: {
  target: DepartmentItem;
  departments: readonly DepartmentItem[];
  treeOptions: readonly DeptTreeNode[];
  onClose: () => void;
}) {
  const [targetParentId, setTargetParentId] = useState<number | null>(target.parentId);
  const action = useApiAction();

  const disabledIds = useMemo(() => {
    const set = new Set<number>();
    for (const dept of departments) {
      if (isLtreeDescendantOrEqual(dept.path, target.path)) {
        set.add(dept.id);
      }
    }
    return set;
  }, [departments, target]);

  const handleSubmit = async () => {
    if (!targetParentId) {
      toast.error("请选择新的上级部门");
      return;
    }
    await action.run(
      (api) =>
        api.POST("/api/departments/{id}/move", {
          params: { path: { id: target.id } },
          body: { targetParentId },
        }),
      {
        fallbackError: "移动部门失败",
        successMessage: "部门移动成功，子树路径与权限快照已同步刷新",
        invalidateKeys: INVALIDATE_SCOPES.departments,
        onSuccess: onClose,
      },
    );
  };

  return (
    <FormDialog
      contentClassName="max-h-[85vh] overflow-y-auto sm:max-w-lg"
      description="选择新的上级部门（自身及全部后代节点已禁用，防止形成循环引用）。"
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={handleSubmit}
      open
      pending={action.pending}
      submitLabel="确认移动"
      submitPendingLabel="移动中..."
      title={`调整上级部门：${target.name}`}
    >
      <DeptTreeSelect
        disabledIds={disabledIds}
        mode="single"
        nodes={treeOptions}
        onChange={setTargetParentId}
        value={targetParentId}
      />
    </FormDialog>
  );
}
