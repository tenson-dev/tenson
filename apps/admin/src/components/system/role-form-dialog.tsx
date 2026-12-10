import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import {
  collectSubtreeValues,
  DATA_SCOPES,
  DATA_SCOPE_VALUES,
  type DataScope,
  dataScopeSchema,
  type PermissionCode,
  type TreeNode,
} from "@workspace/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Field, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { FormDialog } from "../form-dialog";
import { TextFormField } from "../text-form-field";

export type RoleItem = ApiComponents["schemas"]["RoleItem"];
export type PermissionCatalogItem = ApiComponents["schemas"]["PermissionCatalogItem"];
export type PermissionTreeNode = TreeNode<PermissionCatalogItem>;

const roleFormSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, validationMessage("validation.roleCodeRange"))
    .max(64, validationMessage("validation.roleCodeRange"))
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/, validationMessage("validation.roleCodeStart")),
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.roleNamePrompt"))
    .max(100, validationMessage("validation.roleNameMax")),
  status: z.enum(["active", "disabled"]),
  dataScope: dataScopeSchema,
  permCodes: z.array(z.string()),
  customDeptIds: z.array(z.number()),
});

export interface RoleFormDialogProps {
  open: boolean;
  editingRole: RoleItem | null;
  permissionTree: readonly PermissionTreeNode[];
  deptTreeOptions: readonly DeptTreeNode[];
  isSuperAdmin: boolean;
  heldPermSet: ReadonlySet<string>;
  onOpenChange: (open: boolean) => void;
}

export function RoleFormDialog(props: RoleFormDialogProps) {
  if (!props.open) return null;
  return <RoleFormDialogBody {...props} key={props.editingRole?.id ?? "create"} />;
}

function RoleFormDialogBody({
  open,
  editingRole,
  permissionTree,
  deptTreeOptions,
  isSuperAdmin,
  heldPermSet,
  onOpenChange,
}: RoleFormDialogProps) {
  const tSystem = useTranslations("system");
  const tScope = useTranslations("dataScopes");
  const tPermissions = useTranslations("permissions");
  const dataScopeItems = DATA_SCOPE_VALUES.map((value) => ({ value, label: tScope(value) }));
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      code: editingRole?.code ?? "",
      name: editingRole?.name ?? "",
      status: (editingRole?.status ?? "active") as "active" | "disabled",
      dataScope: (editingRole?.dataScope ?? DATA_SCOPES.SELF) as DataScope,
      permCodes: [...(editingRole?.permissionCodes ?? [])],
      customDeptIds: [...(editingRole?.customDeptIds ?? [])],
    },
    validators: {
      onSubmit: roleFormSchema,
    },
    onSubmit: async ({ value }) => {
      const effectiveCustomDepts =
        value.dataScope === DATA_SCOPES.CUSTOM ? value.customDeptIds : [];
      if (editingRole) {
        await action.run(
          (api) =>
            api.PATCH("/api/roles/{id}", {
              params: { path: { id: editingRole.id } },
              body: {
                name: value.name.trim(),
                status: value.status,
                dataScope: value.dataScope,
                permissionCodes: value.permCodes,
                customDeptIds: effectiveCustomDepts,
              },
            }),
          {
            fallbackError: tSystem("roles.updateFailed"),
            successMessage: tSystem("roles.updated"),
            invalidateKeys: INVALIDATE_SCOPES.roles,
            onSuccess: () => onOpenChange(false),
          },
        );
        return;
      }

      await action.run(
        (api) =>
          api.POST("/api/roles", {
            body: {
              code: value.code.trim().toLowerCase(),
              name: value.name.trim(),
              status: value.status,
              dataScope: value.dataScope,
              permissionCodes: value.permCodes,
              customDeptIds: effectiveCustomDepts,
            },
          }),
        {
          fallbackError: tSystem("roles.createFailed"),
          successMessage: tSystem("roles.created"),
          invalidateKeys: INVALIDATE_SCOPES.roles,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  const renderPermissionNodes = (
    nodes: readonly PermissionTreeNode[],
    depth: number,
    selectedCodes: readonly string[],
    onToggle: (node: PermissionTreeNode, checked: boolean) => void,
  ) =>
    nodes.map((node) => {
      const checked = selectedCodes.includes(node.code);
      const disabled = !isSuperAdmin && !heldPermSet.has(node.code);
      const checkboxId = `role-perm-${node.id}`;
      return (
        <div key={node.id}>
          <label
            className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted"
            htmlFor={checkboxId}
            style={{ paddingLeft: `${depth * 18 + 8}px` }}
          >
            <Checkbox
              checked={checked}
              disabled={disabled}
              id={checkboxId}
              onCheckedChange={(next) => onToggle(node, next === true)}
            />
            <span className="font-medium">{tPermissions(node.code as PermissionCode)}</span>
            <code className="text-[10px] text-muted-foreground">{node.code}</code>
          </label>
          {node.children.length > 0
            ? renderPermissionNodes(node.children, depth + 1, selectedCodes, onToggle)
            : null}
        </div>
      );
    });

  return (
    <FormDialog
      contentClassName="sm:max-w-2xl"
      description={tSystem("roles.grantHelp")}
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel={tSystem("roles.save")}
      title={
        editingRole
          ? tSystem("roles.editTitle", { name: editingRole.name })
          : tSystem("roles.create")
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="code">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("roles.code")}
              required
              disabled={Boolean(editingRole)}
              id="role-code"
              placeholder={tSystem("roles.codeExample")}
            />
          )}
        </form.Field>

        <form.Field name="name">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("roles.name")}
              required
              id="role-name"
              placeholder={tSystem("roles.nameExample")}
            />
          )}
        </form.Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="dataScope">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel htmlFor="role-datascope">{tSystem("roles.scopeLabel")}</FieldLabel>
              <Select<DataScope>
                items={dataScopeItems}
                onValueChange={(next) => {
                  if (next) field.handleChange(next);
                }}
                value={field.state.value}
              >
                <SelectTrigger className="w-full" id="role-datascope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {dataScopeItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
        </form.Field>

        <form.Field name="status">
          {(field) => (
            <Field className="gap-1.5">
              <FieldTitle id="role-status-label">{tSystem("common.status")}</FieldTitle>
              <SegmentedControl<"active" | "disabled">
                aria-labelledby="role-status-label"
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
      </div>

      <form.Subscribe selector={(state) => state.values.dataScope}>
        {(dataScope) =>
          dataScope === DATA_SCOPES.CUSTOM ? (
            <form.Field name="customDeptIds">
              {(field) => (
                <Field className="gap-1.5">
                  <div className="text-sm font-medium">{tSystem("roles.customDepartments")}</div>
                  <DeptTreeSelect
                    mode="multiple"
                    nodes={deptTreeOptions}
                    onChange={(next) => field.handleChange(next)}
                    value={field.state.value}
                  />
                </Field>
              )}
            </form.Field>
          ) : null
        }
      </form.Subscribe>

      <form.Field name="permCodes">
        {(field) => {
          const handleTogglePermissionNode = (node: PermissionTreeNode, checked: boolean) => {
            const affected = collectSubtreeValues(node, (item) => item.code).filter(
              (itemCode) => isSuperAdmin || heldPermSet.has(itemCode),
            );
            field.handleChange((prev) => {
              const next = new Set(prev);
              for (const itemCode of affected) {
                if (checked) {
                  next.add(itemCode);
                } else {
                  next.delete(itemCode);
                }
              }
              return Array.from(next);
            });
          };

          return (
            <Field className="gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">{tSystem("roles.permissions")}</span>
                <span className="text-xs text-muted-foreground">
                  {tSystem("roles.selectedPermissions", { count: field.state.value.length })}
                </span>
              </div>
              <ScrollArea className="max-h-64 rounded-lg border bg-background">
                <div className="p-2 pe-3">
                  {renderPermissionNodes(
                    permissionTree,
                    0,
                    field.state.value,
                    handleTogglePermissionNode,
                  )}
                </div>
              </ScrollArea>
            </Field>
          );
        }}
      </form.Field>
    </FormDialog>
  );
}
