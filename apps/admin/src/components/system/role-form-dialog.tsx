import type { ApiComponents } from "@tenson/api-client";
import {
  validationMessage,
  collectSubtreeValues,
  DATA_SCOPES,
  DATA_SCOPE_VALUES,
  type DataScope,
  dataScopeSchema,
  PERMISSIONS,
  type PermissionCode,
} from "@tenson/shared";
import { type DeptTreeNode, DeptTreeSelect } from "@tenson/ui/blocks/dept-tree-select";
import { Button } from "@tenson/ui/components/button";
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

const ROLE_STARTER_TEMPLATES: readonly {
  readonly id: "member" | "deptAdmin" | "auditor";
  readonly labelKey: "roles.templateMember" | "roles.templateDeptAdmin" | "roles.templateAuditor";
  readonly preferredScopes: readonly DataScope[];
  readonly permissions: readonly PermissionCode[];
}[] = [
  {
    id: "member",
    labelKey: "roles.templateMember",
    preferredScopes: [DATA_SCOPES.SELF],
    permissions: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.AGENT_AUTOMATION_LIST,
      PERMISSIONS.AGENT_AUTOMATION_CREATE,
      PERMISSIONS.AGENT_AUTOMATION_UPDATE,
      PERMISSIONS.AGENT_AUTOMATION_DELETE,
      PERMISSIONS.AGENT_AUTOMATION_RUN,
    ],
  },
  {
    id: "deptAdmin",
    labelKey: "roles.templateDeptAdmin",
    preferredScopes: [DATA_SCOPES.DEPT_AND_CHILD, DATA_SCOPES.DEPT, DATA_SCOPES.SELF],
    permissions: [
      PERMISSIONS.SYSTEM_USER_LIST,
      PERMISSIONS.SYSTEM_USER_CREATE,
      PERMISSIONS.SYSTEM_USER_UPDATE,
      PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
      PERMISSIONS.SYSTEM_USER_EXPORT,
      PERMISSIONS.SYSTEM_DEPT_LIST,
      PERMISSIONS.SYSTEM_ROLE_LIST,
      PERMISSIONS.SYSTEM_NOTICE_LIST,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.AGENT_AUTOMATION_LIST,
      PERMISSIONS.AGENT_AUTOMATION_CREATE,
      PERMISSIONS.AGENT_AUTOMATION_UPDATE,
      PERMISSIONS.AGENT_AUTOMATION_DELETE,
      PERMISSIONS.AGENT_AUTOMATION_RUN,
      PERMISSIONS.AGENT_RUN_LIST,
      PERMISSIONS.LOG_AUDIT_LIST,
      PERMISSIONS.LOG_LOGIN_LIST,
    ],
  },
  {
    id: "auditor",
    labelKey: "roles.templateAuditor",
    preferredScopes: [
      DATA_SCOPES.ALL,
      DATA_SCOPES.DEPT_AND_CHILD,
      DATA_SCOPES.DEPT,
      DATA_SCOPES.SELF,
    ],
    permissions: [
      PERMISSIONS.LOG_AUDIT_LIST,
      PERMISSIONS.LOG_LOGIN_LIST,
      PERMISSIONS.MONITOR_JOB_LOG_LIST,
      PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE,
      PERMISSIONS.AGENT_RUN_LIST,
      PERMISSIONS.SYSTEM_USER_LIST,
      PERMISSIONS.SYSTEM_ROLE_LIST,
      PERMISSIONS.SYSTEM_DEPT_LIST,
    ],
  },
];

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
        {!editingRole && !cloneSource ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/25 px-3 py-2">
            <span className="text-xs font-medium text-muted-foreground">
              {tSystem("roles.templatesLabel")}
            </span>
            {ROLE_STARTER_TEMPLATES.map((template) => {
              const matchedPerms = template.permissions.filter((code) => grantable.has(code));
              const scope =
                template.preferredScopes.find((candidate) => allowedScopes.includes(candidate)) ??
                allowedScopes[0] ??
                DATA_SCOPES.SELF;
              return (
                <Button
                  disabled={matchedPerms.length === 0}
                  key={template.id}
                  onClick={() => {
                    form.setFieldValue("dataScope", scope);
                    form.setFieldValue("permCodes", matchedPerms);
                  }}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {tSystem(template.labelKey)}
                </Button>
              );
            })}
          </div>
        ) : null}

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
