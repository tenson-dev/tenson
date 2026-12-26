import type { ApiComponents } from "@tenson/api-client";
import {
  validationMessage,
  collectSubtreeValues,
  DATA_SCOPES,
  DATA_SCOPE_VALUES,
  type DataScope,
  dataScopeSchema,
  type PermissionCode,
} from "@tenson/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@tenson/ui/blocks/dept-tree-select";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { formValidation, useAdminForm, useDialogFormAction } from "../form/admin-form";
import { PermissionMatrix } from "./permission-matrix";
import { roleDiff, cloneRole, type PermissionTreeNode, type RoleItem } from "./role-matrix";

type RoleUpdate = Required<ApiComponents["schemas"]["UpdateRoleBody"]>;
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
  cloneSource: RoleItem | null;
  deptNames: ReadonlyMap<number, string>;
  permissionTree: readonly PermissionTreeNode[];
  deptTreeOptions: readonly DeptTreeNode[];
  isSuperAdmin: boolean;
  heldPermSet: ReadonlySet<string>;
  grantableScopes?: readonly DataScope[];
  onOpenChange: (open: boolean) => void;
}

export function RoleFormDialog(props: RoleFormDialogProps) {
  if (!props.open) return null;
  return <RoleFormDialogBody {...props} />;
}

function RoleFormDialogBody({
  cloneSource,
  deptNames,
  editingRole,
  permissionTree,
  deptTreeOptions,
  isSuperAdmin,
  heldPermSet,
  grantableScopes,
  onOpenChange,
}: RoleFormDialogProps) {
  const tSystem = useTranslations("system");
  const tScope = useTranslations("dataScopes");
  const tPermissions = useTranslations("permissions");
  const allowedScopes = isSuperAdmin || !grantableScopes ? DATA_SCOPE_VALUES : grantableScopes;
  const dataScopeItems = DATA_SCOPE_VALUES.filter(
    (value) => allowedScopes.includes(value) || editingRole?.dataScope === value,
  ).map((value) => ({ value, label: tScope(value) }));
  const action = useDialogFormAction(() => onOpenChange(false));

  const allCodes = permissionTree.flatMap((root) =>
    collectSubtreeValues(root, (node) => node.code),
  );
  const initial =
    editingRole ??
    (cloneSource
      ? cloneRole(cloneSource, allCodes, tSystem("roles.copyName", { name: cloneSource.name }))
      : null);
  const grantable = isSuperAdmin ? new Set(allCodes) : heldPermSet;
  const confirmation = useConfirmAction<{ body: RoleUpdate; description: string }>();
  const updateOptions = {
    fallbackError: tSystem("roles.updateFailed"),
    successMessage: tSystem("roles.updated"),
    invalidateKeys: INVALIDATE_SCOPES.roles,
  };
  function describeChanges(before: RoleItem, body: RoleUpdate) {
    const diff = roleDiff(before, body);
    if (!diff) return null;
    const labels = new Map<string, string>();
    for (const root of permissionTree) {
      for (const code of collectSubtreeValues(root, (node) => node.code)) {
        labels.set(
          code,
          tPermissions(root.code as PermissionCode) +
            " / " +
            tPermissions(code as PermissionCode) +
            " · " +
            code,
        );
      }
    }
    const lines = [tSystem("roles.impact", { count: before.userCount })];
    if (before.status !== body.status) {
      const status = (value: RoleItem["status"]) =>
        tSystem(value === "active" ? "common.enabled" : "common.disabled");
      lines.push(
        tSystem("common.status") + " · " + status(before.status) + " → " + status(body.status),
      );
    }
    if (before.dataScope !== body.dataScope)
      lines.push(
        tSystem("roles.scope") + " · " + tScope(before.dataScope) + " → " + tScope(body.dataScope),
      );
    for (const [title, values] of [
      [tSystem("roles.addedDepts"), diff.addedDepts.map((id) => deptNames.get(id))],
      [tSystem("roles.removedDepts"), diff.removedDepts.map((id) => deptNames.get(id))],
      [tSystem("roles.added"), diff.added.map((code) => labels.get(code))],
      [tSystem("roles.removed"), diff.removed.map((code) => labels.get(code))],
    ] as const) {
      if (values.length) lines.push("", title, ...values.map((value) => "• " + value));
    }
    return lines.join("\n");
  }
  const form = useAdminForm({
    defaultValues: {
      code: initial?.code ?? "",
      name: initial?.name ?? "",
      status: (editingRole?.status ?? "active") as "active" | "disabled",
      dataScope: (initial?.dataScope ?? DATA_SCOPES.SELF) as DataScope,
      permCodes: [...(initial?.permissionCodes ?? [])],
      customDeptIds: [...(initial?.customDeptIds ?? [])],
    },
    ...formValidation(roleFormSchema),
    onSubmit: async ({ value }) => {
      const effectiveCustomDepts =
        value.dataScope === DATA_SCOPES.CUSTOM ? value.customDeptIds : [];
      const body = {
        name: value.name.trim(),
        status: value.status,
        dataScope: value.dataScope,
        permissionCodes: value.permCodes,
        customDeptIds: effectiveCustomDepts,
      };
      if (editingRole) {
        const description = describeChanges(editingRole, body);
        if (description) confirmation.request({ body, description });
        else
          await action.run(
            (api) =>
              api.PATCH("/api/roles/{id}", {
                params: { path: { id: editingRole.id } },
                body: { name: body.name },
              }),
            updateOptions,
          );
        return;
      }

      await action.run(
        (api) =>
          api.POST("/api/roles", {
            body: {
              code: value.code.trim().toLowerCase(),
              ...body,
            },
          }),
        {
          fallbackError: tSystem("roles.createFailed"),
          successMessage: tSystem("roles.created"),
          invalidateKeys: INVALIDATE_SCOPES.roles,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Sheet
        contentClassName="data-[side=right]:sm:max-w-5xl"
        footerNote={<p className="text-xs text-muted-foreground">{tSystem("roles.grantHelp")}</p>}
        onClose={() => onOpenChange(false)}
        submitLabel={tSystem("roles.save")}
        title={
          editingRole
            ? tSystem("roles.editTitle", { name: editingRole.name })
            : tSystem("roles.create")
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="code">
            {(field) => (
              <field.Text
                label={tSystem("roles.code")}
                required
                disabled={Boolean(editingRole)}
                id="role-code"
                placeholder={tSystem("roles.codeExample")}
              />
            )}
          </form.AppField>

          <form.AppField name="name">
            {(field) => (
              <field.Text
                label={tSystem("roles.name")}
                required
                id="role-name"
                placeholder={tSystem("roles.nameExample")}
              />
            )}
          </form.AppField>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="dataScope">
            {(field) => (
              <field.Select
                id="role-datascope"
                label={tSystem("roles.scopeLabel")}
                items={dataScopeItems}
              />
            )}
          </form.AppField>

          <form.AppField name="status">
            {(field) => (
              <field.Segmented
                id="role-status"
                label={tSystem("common.status")}
                fullWidth
                items={[
                  { value: "active", label: tSystem("common.enabled") },
                  { value: "disabled", label: tSystem("common.disabled") },
                ]}
              />
            )}
          </form.AppField>
        </div>

        <form.Subscribe selector={(state) => state.values.dataScope}>
          {(dataScope) =>
            dataScope === DATA_SCOPES.CUSTOM ? (
              <form.AppField name="customDeptIds">
                {(field) => (
                  <field.Control group label={tSystem("roles.customDepartments")}>
                    {() => (
                      <DeptTreeSelect
                        mode="multiple"
                        nodes={deptTreeOptions}
                        onChange={field.handleChange}
                        value={field.state.value}
                      />
                    )}
                  </field.Control>
                )}
              </form.AppField>
            ) : null
          }
        </form.Subscribe>

        <form.AppField name="permCodes">
          {(field) => (
            <field.Control
              group
              label={tSystem("roles.permissions")}
              labelAction={
                <span className="text-xs text-muted-foreground">
                  {tSystem("roles.selectedPermissions", { count: field.state.value.length })}
                </span>
              }
            >
              {() => (
                <PermissionMatrix
                  tree={permissionTree}
                  grantable={grantable}
                  value={field.state.value}
                  onChange={field.handleChange}
                />
              )}
            </field.Control>
          )}
        </form.AppField>
      </form.Sheet>
      {editingRole && (
        <ConfirmActionDialog
          controller={confirmation}
          variant="default"
          title={tSystem("roles.review")}
          description={(target) => target.description}
          confirmText={tSystem("roles.save")}
          onConfirm={({ body }, run) =>
            run(
              (api) =>
                api.PATCH("/api/roles/{id}", { params: { path: { id: editingRole.id } }, body }),
              { ...updateOptions, onSuccess: () => onOpenChange(false) },
            )
          }
        />
      )}
    </form.AppForm>
  );
}
