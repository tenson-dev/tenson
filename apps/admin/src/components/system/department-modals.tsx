import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { isLtreeDescendantOrEqual } from "@workspace/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { Field, FieldError, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { NumberInput } from "@workspace/ui/components/number-input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { useMemo } from "react";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import {
  DEPARTMENT_SORT_ORDER_MAX,
  INTEGER_NUMBER_FORMAT,
  normalizeSortOrder,
} from "../../lib/sort-order";
import { FormDialog } from "../form-dialog";

export type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const createDepartmentSchema = z.object({
  parentId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, "请选择上级部门"),
  name: z.string().trim().min(1, "请输入部门名称").max(100, "部门名称不能超过 100 个字符"),
  sortOrder: z.number().nullable(),
});

const editDepartmentSchema = z.object({
  name: z.string().trim().min(1, "请输入部门名称").max(100, "部门名称不能超过 100 个字符"),
  sortOrder: z.number().nullable(),
  status: z.enum(["active", "disabled"]),
});

const moveDepartmentSchema = z.object({
  targetParentId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, "请选择新的上级部门"),
});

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
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      parentId: defaultParentId,
      name: "",
      sortOrder: 0 as number | null,
    },
    validators: {
      onSubmit: createDepartmentSchema,
    },
    onSubmit: async ({ value }) => {
      if (value.parentId === null) return;
      const parentId = value.parentId;
      await action.run(
        (api) =>
          api.POST("/api/departments", {
            body: {
              parentId,
              name: value.name.trim(),
              sortOrder: normalizeSortOrder(value.sortOrder, DEPARTMENT_SORT_ORDER_MAX),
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
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-lg"
      description="选择上级部门并填写名称，系统将自动维护组织层级路径。"
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel="确认新增"
      submitPendingLabel="提交中..."
      title="新增部门"
    >
      <form.Field name="parentId">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldTitle required>上级部门</FieldTitle>
              <DeptTreeSelect
                mode="single"
                nodes={treeOptions}
                onChange={(next) => field.handleChange(next)}
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      <form.Field name="name">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="dept-create-name" required>
                部门名称
              </FieldLabel>
              <Input
                aria-invalid={invalid || undefined}
                id="dept-create-name"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="例如：华东研发部"
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      <form.Field name="sortOrder">
        {(field) => (
          <Field className="gap-1.5">
            <FieldLabel htmlFor="dept-create-sort">排序值（越小越靠前）</FieldLabel>
            <NumberInput
              controls="stacked"
              format={INTEGER_NUMBER_FORMAT}
              inputId="dept-create-sort"
              max={DEPARTMENT_SORT_ORDER_MAX}
              min={0}
              onValueChange={(next) => field.handleChange(next)}
              smallStep={1}
              value={field.state.value}
            />
          </Field>
        )}
      </form.Field>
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
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      name: target.name,
      sortOrder: target.sortOrder as number | null,
      status: target.status,
    },
    validators: {
      onSubmit: editDepartmentSchema,
    },
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.PATCH("/api/departments/{id}", {
            params: { path: { id: target.id } },
            body: {
              name: value.name.trim(),
              sortOrder: normalizeSortOrder(value.sortOrder, DEPARTMENT_SORT_ORDER_MAX),
              ...(target.parentId !== null ? { status: value.status } : {}),
            },
          }),
        {
          fallbackError: "更新部门失败",
          successMessage: "部门信息已更新",
          invalidateKeys: INVALIDATE_SCOPES.departments,
          onSuccess: onClose,
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-lg"
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={() => form.handleSubmit()}
      open
      pending={action.pending}
      submitLabel="保存修改"
      title={`编辑部门：${target.name}`}
    >
      <form.Field name="name">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="dept-edit-name" required>
                部门名称
              </FieldLabel>
              <Input
                aria-invalid={invalid || undefined}
                id="dept-edit-name"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      <form.Field name="sortOrder">
        {(field) => (
          <Field className="gap-1.5">
            <FieldLabel htmlFor="dept-edit-sort">排序值</FieldLabel>
            <NumberInput
              controls="stacked"
              format={INTEGER_NUMBER_FORMAT}
              inputId="dept-edit-sort"
              max={DEPARTMENT_SORT_ORDER_MAX}
              min={0}
              onValueChange={(next) => field.handleChange(next)}
              smallStep={1}
              value={field.state.value}
            />
          </Field>
        )}
      </form.Field>

      {target.parentId !== null ? (
        <form.Field name="status">
          {(field) => (
            <Field className="gap-1.5">
              <FieldTitle id="dept-edit-status-label">状态</FieldTitle>
              <SegmentedControl<"active" | "disabled">
                aria-labelledby="dept-edit-status-label"
                fullWidth
                onValueChange={(nextStatus) => {
                  if (nextStatus) field.handleChange(nextStatus);
                }}
                value={field.state.value}
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="active">启用</SegmentedControlItem>
                <SegmentedControlItem value="disabled">停用</SegmentedControlItem>
              </SegmentedControl>
            </Field>
          )}
        </form.Field>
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

  const form = useForm({
    defaultValues: {
      targetParentId: target.parentId,
    },
    validators: {
      onSubmit: moveDepartmentSchema,
    },
    onSubmit: async ({ value }) => {
      if (value.targetParentId === null) return;
      const targetParentId = value.targetParentId;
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
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-lg"
      description="选择新的上级部门（自身及全部后代节点已禁用，防止形成循环引用）。"
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={() => form.handleSubmit()}
      open
      pending={action.pending}
      submitLabel="确认移动"
      submitPendingLabel="移动中..."
      title={`调整上级部门：${target.name}`}
    >
      <form.Field name="targetParentId">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <DeptTreeSelect
                disabledIds={disabledIds}
                mode="single"
                nodes={treeOptions}
                onChange={(next) => field.handleChange(next)}
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
    </FormDialog>
  );
}
