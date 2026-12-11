import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import { isLtreeDescendantOrEqual } from "@workspace/shared";
import type { DeptTreeNode } from "@workspace/ui/blocks/dept-tree-select";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import {
  DEPARTMENT_SORT_ORDER_MAX,
  INTEGER_NUMBER_FORMAT,
  normalizeSortOrder,
} from "../../lib/sort-order";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";

export type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const createDepartmentSchema = z.object({
  parentId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, validationMessage("validation.departmentParentRequired")),
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.departmentNamePrompt"))
    .max(100, validationMessage("validation.departmentNameMax")),
  sortOrder: z.number().nullable(),
});

const editDepartmentSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.departmentNamePrompt"))
    .max(100, validationMessage("validation.departmentNameMax")),
  sortOrder: z.number().nullable(),
  status: z.enum(["active", "disabled"]),
});

const moveDepartmentSchema = z.object({
  targetParentId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, validationMessage("validation.departmentNewParent")),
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
  const tSystem = useTranslations("system");
  const action = useDialogFormAction(() => onOpenChange(false));

  const form = useAdminForm({
    defaultValues: {
      parentId: defaultParentId,
      name: "",
      sortOrder: 0 as number | null,
    },
    ...formValidation(createDepartmentSchema),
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
          fallbackError: tSystem("departments.createFailed"),
          successMessage: tSystem("departments.created"),
          invalidateKeys: INVALIDATE_SCOPES.departments,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-lg"
        description={tSystem("departments.createDescription")}
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={tSystem("common.submitNew")}
        submitPendingLabel={tSystem("common.submitting")}
        title={tSystem("departments.create")}
      >
        <form.AppField name="parentId">
          {(field) => (
            <field.Department required label={tSystem("departments.parent")} nodes={treeOptions} />
          )}
        </form.AppField>

        <form.AppField name="name">
          {(field) => (
            <field.Text
              label={tSystem("departments.name")}
              required
              id="dept-create-name"
              placeholder={tSystem("departments.nameExample")}
            />
          )}
        </form.AppField>

        <form.AppField name="sortOrder">
          {(field) => (
            <field.Number
              label={tSystem("departments.sortHelp")}
              controls="stacked"
              format={INTEGER_NUMBER_FORMAT}
              id="dept-create-sort"
              max={DEPARTMENT_SORT_ORDER_MAX}
              min={0}
              smallStep={1}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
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
  const tSystem = useTranslations("system");
  const action = useDialogFormAction(onClose);

  const form = useAdminForm({
    defaultValues: {
      name: target.name,
      sortOrder: target.sortOrder as number | null,
      status: target.status,
    },
    ...formValidation(editDepartmentSchema),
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
          fallbackError: tSystem("departments.updateFailed"),
          successMessage: tSystem("departments.updated"),
          invalidateKeys: INVALIDATE_SCOPES.departments,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-lg"
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
        open
        submitLabel={tSystem("common.saveChanges")}
        title={tSystem("departments.editTitle", { name: target.name })}
      >
        <form.AppField name="name">
          {(field) => (
            <field.Text label={tSystem("departments.name")} required id="dept-edit-name" />
          )}
        </form.AppField>

        <form.AppField name="sortOrder">
          {(field) => (
            <field.Number
              label={tSystem("common.sortValue")}
              controls="stacked"
              format={INTEGER_NUMBER_FORMAT}
              id="dept-edit-sort"
              max={DEPARTMENT_SORT_ORDER_MAX}
              min={0}
              smallStep={1}
            />
          )}
        </form.AppField>

        {target.parentId !== null ? (
          <form.AppField name="status">
            {(field) => (
              <field.Segmented
                id="dept-edit-status"
                label={tSystem("common.status")}
                fullWidth
                items={[
                  { value: "active", label: tSystem("common.enabled") },
                  { value: "disabled", label: tSystem("common.disabled") },
                ]}
              />
            )}
          </form.AppField>
        ) : null}
      </form.Dialog>
    </form.AppForm>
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
  const tSystem = useTranslations("system");
  const action = useDialogFormAction(onClose);

  const disabledIds = useMemo(() => {
    const set = new Set<number>();
    for (const dept of departments) {
      if (isLtreeDescendantOrEqual(dept.path, target.path)) {
        set.add(dept.id);
      }
    }
    return set;
  }, [departments, target]);

  const form = useAdminForm({
    defaultValues: {
      targetParentId: target.parentId,
    },
    ...formValidation(moveDepartmentSchema),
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
          fallbackError: tSystem("departments.moveFailed"),
          successMessage: tSystem("departments.moved"),
          invalidateKeys: INVALIDATE_SCOPES.departments,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-lg"
        description={tSystem("departments.moveDescription")}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
        open
        submitLabel={tSystem("departments.moveConfirm")}
        submitPendingLabel={tSystem("departments.moving")}
        title={tSystem("departments.moveTitle", { name: target.name })}
      >
        <form.AppField name="targetParentId">
          {(field) => (
            <field.Department
              id="dept-move-parent"
              labelClassName="sr-only"
              label={tSystem("departments.parent")}
              required
              disabledIds={disabledIds}
              nodes={treeOptions}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}
