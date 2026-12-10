import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import { isLtreeDescendantOrEqual } from "@workspace/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { Field, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { NumberInput } from "@workspace/ui/components/number-input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { isFieldInvalid } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import {
  DEPARTMENT_SORT_ORDER_MAX,
  INTEGER_NUMBER_FORMAT,
  normalizeSortOrder,
} from "../../lib/sort-order";
import { DepartmentFormField } from "../department-form-field";
import { FormDialog } from "../form-dialog";
import { FormFieldError } from "../form-field-error";
import { TextFormField } from "../text-form-field";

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
          fallbackError: tSystem("departments.createFailed"),
          successMessage: tSystem("departments.created"),
          invalidateKeys: INVALIDATE_SCOPES.departments,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-lg"
      description={tSystem("departments.createDescription")}
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel={tSystem("common.submitNew")}
      submitPendingLabel={tSystem("common.submitting")}
      title={tSystem("departments.create")}
    >
      <form.Field name="parentId">
        {(field) => (
          <DepartmentFormField
            field={field}
            label={tSystem("departments.parent")}
            nodes={treeOptions}
          />
        )}
      </form.Field>

      <form.Field name="name">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("departments.name")}
            required
            id="dept-create-name"
            placeholder={tSystem("departments.nameExample")}
          />
        )}
      </form.Field>

      <form.Field name="sortOrder">
        {(field) => (
          <Field className="gap-1.5">
            <FieldLabel htmlFor="dept-create-sort">{tSystem("departments.sortHelp")}</FieldLabel>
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
  const tSystem = useTranslations("system");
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
          fallbackError: tSystem("departments.updateFailed"),
          successMessage: tSystem("departments.updated"),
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
      submitLabel={tSystem("common.saveChanges")}
      title={tSystem("departments.editTitle", { name: target.name })}
    >
      <form.Field name="name">
        {(field) => (
          <TextFormField
            field={field}
            label={tSystem("departments.name")}
            required
            id="dept-edit-name"
          />
        )}
      </form.Field>

      <form.Field name="sortOrder">
        {(field) => (
          <Field className="gap-1.5">
            <FieldLabel htmlFor="dept-edit-sort">{tSystem("common.sortValue")}</FieldLabel>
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
              <FieldTitle id="dept-edit-status-label">{tSystem("common.status")}</FieldTitle>
              <SegmentedControl<"active" | "disabled">
                aria-labelledby="dept-edit-status-label"
                fullWidth
                onValueChange={(nextStatus) => {
                  if (nextStatus) field.handleChange(nextStatus);
                }}
                value={field.state.value}
              >
                <SegmentedControlIndicator />
                <SegmentedControlItem value="active">
                  {tSystem("common.enabled")}
                </SegmentedControlItem>
                <SegmentedControlItem value="disabled">
                  {tSystem("common.disabled")}
                </SegmentedControlItem>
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
  const tSystem = useTranslations("system");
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
          fallbackError: tSystem("departments.moveFailed"),
          successMessage: tSystem("departments.moved"),
          invalidateKeys: INVALIDATE_SCOPES.departments,
          onSuccess: onClose,
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-lg"
      description={tSystem("departments.moveDescription")}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={() => form.handleSubmit()}
      open
      pending={action.pending}
      submitLabel={tSystem("departments.moveConfirm")}
      submitPendingLabel={tSystem("departments.moving")}
      title={tSystem("departments.moveTitle", { name: target.name })}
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
                <FormFieldError
                  className="text-xs"
                  errors={field.state.meta.errors}
                  value={field.state.value}
                />
              ) : null}
            </Field>
          );
        }}
      </form.Field>
    </FormDialog>
  );
}
