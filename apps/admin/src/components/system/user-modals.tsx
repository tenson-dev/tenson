import type { ApiComponents } from "@tenson/api-client";
import {
  createAdminResetPasswordSchema,
  createInitialPasswordSchema,
  validationMessage,
} from "@tenson/shared";
import type { DeptTreeNode } from "@tenson/ui/blocks/dept-tree-select";
import { Button } from "@tenson/ui/components/button";
import { Checkbox } from "@tenson/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@tenson/ui/components/dialog";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { toast } from "@tenson/ui/components/toast";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import {
  changedFields,
  formValidation,
  useAdminForm,
  useDialogFormAction,
} from "../form/admin-form";

export type UserItem = ApiComponents["schemas"]["UserItem"];
export type AssignableRole = ApiComponents["schemas"]["RoleOptionsResponse"]["items"][number];

const userProfileFields = {
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.namePrompt"))
    .max(100, validationMessage("validation.displayNameMax")),
  email: z
    .string()
    .trim()
    .pipe(z.email(validationMessage("validation.emailPrompt"))),
  phone: z.string().trim().max(32, validationMessage("validation.phoneMax")),
};

const createUserSchema = (min: number, serviceAccount: boolean) =>
  z.object({
    username: z
      .string()
      .trim()
      .min(3, validationMessage("validation.loginUsernameMin"))
      .max(30, validationMessage("validation.loginUsernameMax"))
      .regex(/^[a-zA-Z0-9_.-]+$/, validationMessage("validation.loginUsernameFormat")),
    ...userProfileFields,
    password: serviceAccount ? z.literal("") : createInitialPasswordSchema(min),
    mustChangePassword: z.boolean(),
    deptId: z
      .number()
      .int()
      .positive()
      .nullable()
      .refine((value) => value !== null, validationMessage("validation.userDepartmentRequired")),
    roleIds: z.array(z.number()),
  });

const editUserSchema = z.object({
  ...userProfileFields,
  clearPhone: z.boolean(),
  deptId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, validationMessage("validation.departmentUnset")),
  roleIds: z.array(z.number()),
});

export interface CreateUserDialogProps {
  open: boolean;
  serviceAccount?: boolean;
  defaultDeptId: number | null;
  passwordMinLength: number;
  deptTreeOptions: readonly DeptTreeNode[];
  assignableRoles: readonly AssignableRole[];
  onOpenChange: (open: boolean) => void;
}

export function CreateUserDialog(props: CreateUserDialogProps) {
  if (!props.open) return null;
  return <CreateUserDialogBody {...props} key={`create-${props.defaultDeptId ?? 0}`} />;
}

function CreateUserDialogBody({
  open,
  defaultDeptId,
  serviceAccount = false,
  passwordMinLength,
  deptTreeOptions,
  assignableRoles,
  onOpenChange,
}: CreateUserDialogProps) {
  const tSystem = useTranslations("system");
  const credentials = useTranslations("credentials");
  const action = useDialogFormAction(() => onOpenChange(false));

  const form = useAdminForm({
    defaultValues: {
      username: "",
      name: "",
      email: "",
      phone: "",
      password: "",
      mustChangePassword: false,
      deptId: defaultDeptId,
      roleIds: [] as number[],
    },
    ...formValidation(createUserSchema(passwordMinLength, serviceAccount)),
    onSubmit: async ({ value }) => {
      if (value.deptId === null) return;
      const body = {
        username: value.username.trim(),
        name: value.name.trim(),
        email: value.email.trim(),
        ...(value.phone.trim() ? { phone: value.phone.trim() } : {}),
        deptId: value.deptId,
        roleIds: value.roleIds,
      };
      await action.run(
        (api) =>
          serviceAccount
            ? api.POST("/api/service-accounts", { body })
            : api.POST("/api/users", {
                body: {
                  ...body,
                  password: value.password,
                  mustChangePassword: value.mustChangePassword,
                },
              }),
        {
          fallbackError: tSystem("users.createFailed"),
          successMessage: tSystem("users.created"),
          invalidateKeys: INVALIDATE_SCOPES.users,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-xl"
        description={
          serviceAccount ? credentials("serviceDescription") : tSystem("users.createDescription")
        }
        onOpenChange={onOpenChange}
        open={open}
        submitLabel={tSystem("common.submitNew")}
        submitPendingLabel={tSystem("common.creating")}
        title={serviceAccount ? credentials("createService") : tSystem("users.create")}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="username">
            {(field) => (
              <field.Text
                label={tSystem("users.loginUsername")}
                required
                id="user-create-username"
                placeholder={tSystem("users.usernameExample")}
                description={tSystem("users.usernameHelp")}
                descriptionClassName="text-xs"
              />
            )}
          </form.AppField>

          <form.AppField name="name">
            {(field) => (
              <field.Text
                label={tSystem("users.displayName")}
                required
                id="user-create-name"
                placeholder={tSystem("users.nameExample")}
                description={tSystem("users.nameHelp")}
                descriptionClassName="text-xs"
              />
            )}
          </form.AppField>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="email">
            {(field) => (
              <field.Text
                label={tSystem("users.email")}
                required
                id="user-create-email"
                placeholder={tSystem("users.emailExample")}
                type="email"
              />
            )}
          </form.AppField>

          {!serviceAccount && (
            <form.AppField name="password">
              {(field) => (
                <field.Password
                  id="user-create-password"
                  label={tSystem("users.initialPassword", { min: passwordMinLength })}
                  required
                />
              )}
            </form.AppField>
          )}
        </div>

        {!serviceAccount && (
          <form.AppField name="mustChangePassword">
            {(field) => (
              <field.Switch
                label={tSystem("users.mustChangePassword")}
                id="user-create-must-change-password"
              />
            )}
          </form.AppField>
        )}

        <form.AppField name="phone">
          {(field) => (
            <field.Phone
              id="user-create-phone"
              label={tSystem("users.optionalPhone")}
              placeholder={tSystem("users.phonePlaceholder")}
              showFlags
            />
          )}
        </form.AppField>

        <form.AppField name="deptId">
          {(field) => (
            <field.Department
              required
              label={tSystem("users.assignedDepartment")}
              nodes={deptTreeOptions}
            />
          )}
        </form.AppField>

        <form.AppField name="roleIds">
          {(field) => (
            <field.CheckboxGroup
              id="user-create-role"
              label={tSystem("users.rolesMulti")}
              items={assignableRoles.map((role) => ({ value: role.id, label: role.name }))}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}

export interface EditUserDialogProps {
  target: UserItem | null;
  deptTreeOptions: readonly DeptTreeNode[];
  assignableRoles: readonly AssignableRole[];
  onSaved: (id: string) => void;
  onClose: () => void;
}

export function EditUserDialog(props: EditUserDialogProps) {
  if (!props.target) return null;
  return <EditUserDialogBody {...props} key={props.target.id} target={props.target} />;
}

function EditUserDialogBody({
  target,
  deptTreeOptions,
  assignableRoles,
  onClose,
  onSaved,
}: Omit<EditUserDialogProps, "target"> & { target: UserItem }) {
  const tSystem = useTranslations("system");
  const action = useDialogFormAction(() => {
    onSaved(target.id);
    onClose();
  });

  const initial = {
    name: target.name,
    email: target.email,
    deptId: target.deptId,
    roleIds: [...target.roleIds],
  };
  const form = useAdminForm({
    defaultValues: { ...initial, phone: "", clearPhone: false },
    ...formValidation(editUserSchema),
    onSubmit: async ({ value }) => {
      if (value.deptId === null) return;
      const { name, email, deptId, roleIds, phone, clearPhone } = value;
      const changes = changedFields(initial, {
        name: name.trim(),
        email: email.trim(),
        deptId,
        roleIds,
      });
      const body = {
        ...changes,
        ...(clearPhone ? { phone: null } : phone.trim() ? { phone: phone.trim() } : {}),
      };
      if (!Object.keys(body).length) return onClose();
      await action.run(
        (api) =>
          api.PATCH("/api/users/{id}", {
            params: { path: { id: target.id } },
            body,
          }),
        {
          fallbackError: tSystem("users.updateFailed"),
          successMessage: tSystem("users.updated"),
          invalidateKeys: INVALIDATE_SCOPES.users,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-xl"
        description={tSystem("users.lockedUsername", { username: target.username })}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
        open
        submitLabel={tSystem("common.saveChanges")}
        title={tSystem("users.editTitle", { name: target.name })}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <form.AppField name="name">
            {(field) => (
              <field.Text
                label={tSystem("users.displayName")}
                required
                id="user-edit-name"
                placeholder={tSystem("users.nameExample")}
              />
            )}
          </form.AppField>

          <form.AppField name="email">
            {(field) => (
              <field.Text
                label={tSystem("users.email")}
                required
                id="user-edit-email"
                placeholder={tSystem("users.emailExample")}
                type="email"
              />
            )}
          </form.AppField>
        </div>

        <form.Subscribe selector={(state) => state.values.clearPhone}>
          {(clearPhone) => (
            <form.AppField name="phone">
              {(field) => (
                <field.Phone
                  id="user-edit-phone"
                  label={tSystem("users.retainPhone")}
                  disabled={clearPhone}
                  placeholder={
                    target.phoneMasked
                      ? tSystem("users.replacePhone", { number: target.phoneMasked })
                      : tSystem("users.phonePlaceholder")
                  }
                  showFlags
                  labelAction={
                    target.phoneMasked ? (
                      <form.Field name="clearPhone">
                        {(clearField) => (
                          <label
                            className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"
                            htmlFor="user-edit-clear-phone"
                          >
                            <Checkbox
                              checked={clearField.state.value}
                              id="user-edit-clear-phone"
                              onCheckedChange={(checked) => {
                                const next = checked === true;
                                clearField.handleChange(next);
                                if (next) field.handleChange("");
                              }}
                            />
                            <span>{tSystem("users.clearPhone")}</span>
                          </label>
                        )}
                      </form.Field>
                    ) : null
                  }
                />
              )}
            </form.AppField>
          )}
        </form.Subscribe>

        <form.AppField name="deptId">
          {(field) => (
            <field.Department
              required
              label={tSystem("users.updateDepartment")}
              nodes={deptTreeOptions}
            />
          )}
        </form.AppField>

        <form.AppField name="roleIds">
          {(field) => (
            <field.CheckboxGroup
              id="user-edit-role"
              label={tSystem("users.assignRoles")}
              items={assignableRoles.map((role) => ({ value: role.id, label: role.name }))}
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}

export interface ResetPasswordDialogProps {
  target: UserItem | null;
  passwordMinLength: number;
  onSaved: (id: string) => void;
  onClose: () => void;
}

export function ResetPasswordDialog(props: ResetPasswordDialogProps) {
  if (!props.target) return null;
  return <ResetPasswordDialogBody {...props} key={props.target.id} target={props.target} />;
}

function ResetPasswordDialogBody({
  target,
  onClose,
  onSaved,
  passwordMinLength,
}: Omit<ResetPasswordDialogProps, "target"> & { target: UserItem }) {
  const tSystem = useTranslations("system");
  const action = useDialogFormAction(() => {
    onSaved(target.id);
    onClose();
  });

  const form = useAdminForm({
    defaultValues: {
      newPassword: "",
      mustChangePassword: false,
    },
    ...formValidation(
      z.object({
        newPassword: createAdminResetPasswordSchema(passwordMinLength),
        mustChangePassword: z.boolean(),
      }),
    ),
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.POST("/api/users/{id}/reset-password", {
            params: { path: { id: target.id } },
            body: value,
          }),
        {
          fallbackError: tSystem("users.resetFailed"),
          successMessage: tSystem("users.passwordReset", { name: target.name }),
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        contentClassName="sm:max-w-md"
        onOpenChange={(nextOpen) => {
          if (!nextOpen) onClose();
        }}
        open
        agentConfirm={tSystem("users.resetPasswordConsequence", { name: target.name })}
        submitLabel={tSystem("users.resetConfirm")}
        submitPendingLabel={tSystem("common.submitting")}
        title={tSystem("users.resetTitle", { name: target.name })}
      >
        <form.AppField name="newPassword">
          {(field) => (
            <field.Password
              id="user-reset-password"
              label={tSystem("users.newPassword", { min: passwordMinLength })}
              required
            />
          )}
        </form.AppField>
        <form.AppField name="mustChangePassword">
          {(field) => (
            <field.Switch
              label={tSystem("users.mustChangePassword")}
              id="user-reset-must-change-password"
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}

export function RevealPhoneDialog({
  target,
  onClose,
}: {
  target: UserItem | null;
  onClose: () => void;
}) {
  const tSystem = useTranslations("system");
  const revealQuery = $api.useQuery(
    "get",
    "/api/users/{id}/phone",
    {
      params: { path: { id: target?.id ?? "" } },
    },
    {
      enabled: Boolean(target),
      staleTime: 0,
      gcTime: 0,
      retry: false,
    },
  );

  const revealedPhone = revealQuery.data?.phone ?? null;

  const handleCopy = async () => {
    if (!revealedPhone) return;
    try {
      await navigator.clipboard.writeText(revealedPhone);
      toast.success(tSystem("users.copiedPhone"));
    } catch {
      toast.error(tSystem("users.copyFailed"));
    }
  };

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      open={Boolean(target)}
    >
      <DialogContent className="flex max-h-dvh flex-col sm:max-w-md" data-agent-hidden>
        <DialogHeader>
          <DialogTitle>
            {tSystem("users.revealPhoneTitle", { name: target?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>{tSystem("users.revealPhoneAudit")}</DialogDescription>
        </DialogHeader>

        <ScrollArea className="min-h-0">
          {revealQuery.isPending ? (
            <Skeleton className="h-12 w-full rounded-lg" />
          ) : revealQuery.isError ? (
            <QueryErrorAlert
              message={tSystem("users.revealPhoneFailed")}
              onRetry={() => void revealQuery.refetch()}
            />
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
              <span className="font-mono text-base font-semibold tracking-wide">
                {revealedPhone ?? tSystem("users.phoneNotSet")}
              </span>
              {revealedPhone ? (
                <Button onClick={() => void handleCopy()} size="xs" type="button" variant="outline">
                  {tSystem("common.copy")}
                </Button>
              ) : null}
            </div>
          )}
        </ScrollArea>
        <DialogFooter>
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {tSystem("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
