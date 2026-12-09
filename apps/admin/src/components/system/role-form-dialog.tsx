import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import {
  collectSubtreeValues,
  DATA_SCOPES,
  type DataScope,
  dataScopeSchema,
  type TreeNode,
} from "@workspace/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Field, FieldError, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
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
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { FormDialog } from "../form-dialog";

export type RoleItem = ApiComponents["schemas"]["RoleItem"];
export type PermissionCatalogItem = ApiComponents["schemas"]["PermissionCatalogItem"];
export type PermissionTreeNode = TreeNode<PermissionCatalogItem>;

export const DATA_SCOPE_LABELS: Record<DataScope, string> = {
  ALL: "全部数据",
  CUSTOM: "自定义部门",
  DEPT: "仅本部门",
  DEPT_AND_CHILD: "本部门及以下",
  SELF: "仅本人",
};

const DATA_SCOPE_SELECT_ITEMS = (
  Object.entries(DATA_SCOPE_LABELS) as Array<[DataScope, string]>
).map(([value, label]) => ({
  value,
  label: `${label} (${value})`,
}));

const roleFormSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, "角色编码长度需在 2–64 个字符之间")
    .max(64, "角色编码长度需在 2–64 个字符之间")
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/, "须以字母开头，仅允许字母、数字、下划线和连字符"),
  name: z.string().trim().min(1, "请输入角色名称").max(100, "角色名称不能超过 100 个字符"),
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
            fallbackError: "更新角色失败",
            successMessage: "角色权限与数据范围已更新，关联用户无需重新登录即可生效",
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
          fallbackError: "新增角色失败",
          successMessage: "角色创建成功",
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
            <span className="font-medium">{node.name}</span>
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
      description="非超级管理员仅可授予自身持有的权限码与数据范围。"
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel="保存角色"
      title={editingRole ? `编辑角色：${editingRole.name}` : "新增角色"}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="code">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="role-code" required>
                  角色编码
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  disabled={Boolean(editingRole)}
                  id="role-code"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如：dept_manager"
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
                <FieldLabel htmlFor="role-name" required>
                  角色名称
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="role-name"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如：部门经理"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="dataScope">
          {(field) => (
            <Field className="gap-1.5">
              <FieldLabel htmlFor="role-datascope">数据范围 (Data Scope)</FieldLabel>
              <Select<DataScope>
                items={DATA_SCOPE_SELECT_ITEMS}
                onValueChange={(next) => {
                  if (next) field.handleChange(next);
                }}
                value={field.state.value}
              >
                <SelectTrigger className="w-full" id="role-datascope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DATA_SCOPE_SELECT_ITEMS.map((item) => (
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
              <FieldTitle id="role-status-label">状态</FieldTitle>
              <SegmentedControl<"active" | "disabled">
                aria-labelledby="role-status-label"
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
      </div>

      <form.Subscribe selector={(state) => state.values.dataScope}>
        {(dataScope) =>
          dataScope === DATA_SCOPES.CUSTOM ? (
            <form.Field name="customDeptIds">
              {(field) => (
                <Field className="gap-1.5">
                  <div className="text-sm font-medium">自定义数据范围部门（多选）</div>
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
                <span className="text-sm font-medium">功能权限树</span>
                <span className="text-xs text-muted-foreground">
                  已勾选 {field.state.value.length} 项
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
