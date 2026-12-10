import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { validationMessage } from "@workspace/shared";
import type { DeptTreeNode } from "@workspace/ui/blocks/dept-tree-select";
import { PhoneInput } from "@workspace/ui/blocks/phone-input";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Field, FieldDescription, FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { PasswordInput } from "@workspace/ui/components/password-input";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { toast } from "@workspace/ui/components/toast";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { isFieldInvalid } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { DepartmentFormField } from "../department-form-field";
import { FormDialog } from "../form-dialog";
import { FormFieldError } from "../form-field-error";
import { QueryErrorAlert } from "../query-error-alert";
import { TextFormField } from "../text-form-field";

export type UserItem = ApiComponents["schemas"]["UserItem"];
export type AssignableRole = ApiComponents["schemas"]["RoleItem"];

function UserRoleField({
  roles,
  label,
  idPrefix,
  field,
}: {
  roles: readonly AssignableRole[];
  label: string;
  idPrefix: string;
  field: {
    state: { value: number[] };
    handleChange: (update: (current: number[]) => number[]) => void;
  };
}) {
  return (
    <Field className="gap-1.5">
      <FieldTitle>{label}</FieldTitle>
      <div className="flex flex-wrap gap-2 rounded-lg border p-3">
        {roles.map(({ id, name }) => {
          const checkboxId = `${idPrefix}-${id}`;
          return (
            <label
              className="flex cursor-pointer items-center gap-1.5 text-xs"
              htmlFor={checkboxId}
              key={id}
            >
              <Checkbox
                checked={field.state.value.includes(id)}
                id={checkboxId}
                onCheckedChange={() =>
                  field.handleChange((current) =>
                    current.includes(id)
                      ? current.filter((roleId) => roleId !== id)
                      : [...current, id],
                  )
                }
              />
              <span>{name}</span>
            </label>
          );
        })}
      </div>
    </Field>
  );
}

const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, validationMessage("validation.loginUsernameMin"))
    .max(30, validationMessage("validation.loginUsernameMax"))
    .regex(/^[a-zA-Z0-9_.-]+$/, validationMessage("validation.loginUsernameFormat")),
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
  password: z.string().min(8, validationMessage("validation.passwordInitialMin")),
  deptId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, validationMessage("validation.userDepartmentRequired")),
  roleIds: z.array(z.number()),
});

const editUserSchema = z.object({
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
  clearPhone: z.boolean(),
  deptId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, validationMessage("validation.departmentUnset")),
  roleIds: z.array(z.number()),
});

const resetPasswordSchema = z.object({
  newPassword: z.string().min(8, validationMessage("validation.passwordNewMin")),
});

export interface CreateUserDialogProps {
  open: boolean;
  defaultDeptId: number | null;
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
  deptTreeOptions,
  assignableRoles,
  onOpenChange,
}: CreateUserDialogProps) {
  const tSystem = useTranslations("system");
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      username: "",
      name: "",
      email: "",
      phone: "",
      password: "",
      deptId: defaultDeptId,
      roleIds: [] as number[],
    },
    validators: {
      onSubmit: createUserSchema,
    },
    onSubmit: async ({ value }) => {
      if (value.deptId === null) return;
      const deptId = value.deptId;
      await action.run(
        (api) =>
          api.POST("/api/users", {
            body: {
              username: value.username.trim(),
              name: value.name.trim(),
              email: value.email.trim(),
              ...(value.phone.trim() ? { phone: value.phone.trim() } : {}),
              password: value.password,
              deptId,
              roleIds: value.roleIds,
            },
          }),
        {
          fallbackError: tSystem("users.createFailed"),
          successMessage: tSystem("users.created"),
          invalidateKeys: INVALIDATE_SCOPES.users,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-xl"
      description={tSystem("users.createDescription")}
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel={tSystem("common.submitNew")}
      submitPendingLabel={tSystem("common.creating")}
      title={tSystem("users.create")}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="username">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("users.loginUsername")}
              required
              id="user-create-username"
              placeholder={tSystem("users.usernameExample")}
            >
              <FieldDescription className="text-xs">
                {tSystem("users.usernameHelp")}
              </FieldDescription>
            </TextFormField>
          )}
        </form.Field>

        <form.Field name="name">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("users.displayName")}
              required
              id="user-create-name"
              placeholder={tSystem("users.nameExample")}
            >
              <FieldDescription className="text-xs">{tSystem("users.nameHelp")}</FieldDescription>
            </TextFormField>
          )}
        </form.Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="email">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("users.email")}
              required
              id="user-create-email"
              placeholder={tSystem("users.emailExample")}
              type="email"
            />
          )}
        </form.Field>

        <form.Field name="password">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="user-create-password" required>
                  {tSystem("users.initialPassword")}
                </FieldLabel>
                <PasswordInput
                  aria-invalid={invalid || undefined}
                  autoComplete="new-password"
                  inputId="user-create-password"
                  name={field.name}
                  onValueChange={(next) => field.handleChange(next)}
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
      </div>

      <form.Field name="phone">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="user-create-phone">{tSystem("users.optionalPhone")}</FieldLabel>
              <PhoneInput
                aria-invalid={invalid || undefined}
                defaultCountry="CN"
                id="user-create-phone"
                name={field.name}
                onBlur={field.handleBlur}
                onValueChange={(next) => field.handleChange(next ?? "")}
                placeholder={tSystem("users.phonePlaceholder")}
                showFlags
                value={field.state.value || null}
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

      <form.Field name="deptId">
        {(field) => (
          <DepartmentFormField
            field={field}
            label={tSystem("users.assignedDepartment")}
            nodes={deptTreeOptions}
          />
        )}
      </form.Field>

      <form.Field name="roleIds">
        {(field) => (
          <UserRoleField
            field={field}
            idPrefix="user-create-role"
            label={tSystem("users.rolesMulti")}
            roles={assignableRoles}
          />
        )}
      </form.Field>
    </FormDialog>
  );
}

export interface EditUserDialogProps {
  target: UserItem | null;
  deptTreeOptions: readonly DeptTreeNode[];
  assignableRoles: readonly AssignableRole[];
  onClose: () => void;
}

export function EditUserDialog(props: EditUserDialogProps) {
  if (!props.target) return null;
  return (
    <EditUserDialogBody
      assignableRoles={props.assignableRoles}
      deptTreeOptions={props.deptTreeOptions}
      key={props.target.id}
      onClose={props.onClose}
      target={props.target}
    />
  );
}

function EditUserDialogBody({
  target,
  deptTreeOptions,
  assignableRoles,
  onClose,
}: {
  target: UserItem;
  deptTreeOptions: readonly DeptTreeNode[];
  assignableRoles: readonly AssignableRole[];
  onClose: () => void;
}) {
  const tSystem = useTranslations("system");
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      name: target.name,
      email: target.email,
      phone: "",
      clearPhone: false,
      deptId: target.deptId as number | null,
      roleIds: [...target.roleIds],
    },
    validators: {
      onSubmit: editUserSchema,
    },
    onSubmit: async ({ value }) => {
      if (value.deptId === null) return;
      const deptId = value.deptId;
      await action.run(
        (api) =>
          api.PATCH("/api/users/{id}", {
            params: { path: { id: target.id } },
            body: {
              name: value.name.trim(),
              email: value.email.trim(),
              ...(value.clearPhone
                ? { phone: null }
                : value.phone.trim()
                  ? { phone: value.phone.trim() }
                  : {}),
              deptId,
              roleIds: value.roleIds,
            },
          }),
        {
          fallbackError: tSystem("users.updateFailed"),
          successMessage: tSystem("users.updated"),
          invalidateKeys: INVALIDATE_SCOPES.users,
          onSuccess: onClose,
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-xl"
      description={
        target.username ? tSystem("users.lockedUsername", { username: target.username }) : undefined
      }
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={() => form.handleSubmit()}
      open
      pending={action.pending}
      submitLabel={tSystem("common.saveChanges")}
      title={tSystem("users.editTitle", { name: target.name })}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="name">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("users.displayName")}
              required
              id="user-edit-name"
              placeholder={tSystem("users.nameExample")}
            />
          )}
        </form.Field>

        <form.Field name="email">
          {(field) => (
            <TextFormField
              field={field}
              label={tSystem("users.email")}
              required
              id="user-edit-email"
              placeholder={tSystem("users.emailExample")}
              type="email"
            />
          )}
        </form.Field>
      </div>

      <form.Subscribe selector={(state) => state.values.clearPhone}>
        {(clearPhone) => (
          <form.Field name="phone">
            {(field) => {
              const invalid = isFieldInvalid(field.state.meta);
              return (
                <Field className="gap-1.5" data-invalid={invalid || undefined}>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="user-edit-phone">
                      {tSystem("users.retainPhone")}
                    </FieldLabel>
                    {target.phoneMasked ? (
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
                    ) : null}
                  </div>
                  <PhoneInput
                    aria-invalid={invalid || undefined}
                    defaultCountry="CN"
                    disabled={clearPhone}
                    id="user-edit-phone"
                    name={field.name}
                    onBlur={field.handleBlur}
                    onValueChange={(next) => field.handleChange(next ?? "")}
                    placeholder={
                      target.phoneMasked
                        ? tSystem("users.replacePhone", { number: target.phoneMasked })
                        : tSystem("users.phonePlaceholder")
                    }
                    showFlags
                    value={field.state.value || null}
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
        )}
      </form.Subscribe>

      <form.Field name="deptId">
        {(field) => (
          <DepartmentFormField
            field={field}
            label={tSystem("users.updateDepartment")}
            nodes={deptTreeOptions}
          />
        )}
      </form.Field>

      <form.Field name="roleIds">
        {(field) => (
          <UserRoleField
            field={field}
            idPrefix="user-edit-role"
            label={tSystem("users.assignRoles")}
            roles={assignableRoles}
          />
        )}
      </form.Field>
    </FormDialog>
  );
}

export interface ResetPasswordDialogProps {
  target: UserItem | null;
  onClose: () => void;
}

export function ResetPasswordDialog(props: ResetPasswordDialogProps) {
  if (!props.target) return null;
  return (
    <ResetPasswordDialogBody key={props.target.id} onClose={props.onClose} target={props.target} />
  );
}

function ResetPasswordDialogBody({ target, onClose }: { target: UserItem; onClose: () => void }) {
  const tSystem = useTranslations("system");
  const action = useApiAction();

  const form = useForm({
    defaultValues: {
      newPassword: "",
    },
    validators: {
      onSubmit: resetPasswordSchema,
    },
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.POST("/api/users/{id}/reset-password", {
            params: { path: { id: target.id } },
            body: { newPassword: value.newPassword },
          }),
        {
          fallbackError: tSystem("users.resetFailed"),
          successMessage: tSystem("users.passwordReset", { name: target.name }),
          onSuccess: onClose,
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-md"
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={() => form.handleSubmit()}
      open
      pending={action.pending}
      submitLabel={tSystem("users.resetConfirm")}
      submitPendingLabel={tSystem("common.submitting")}
      title={tSystem("users.resetTitle", { name: target.name })}
    >
      <form.Field name="newPassword">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="user-reset-password" required>
                {tSystem("users.newPassword")}
              </FieldLabel>
              <PasswordInput
                aria-invalid={invalid || undefined}
                autoComplete="new-password"
                inputId="user-reset-password"
                name={field.name}
                onValueChange={(next) => field.handleChange(next)}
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {tSystem("users.revealPhoneTitle", { name: target?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>{tSystem("users.revealPhoneAudit")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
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

          <div className="flex justify-end">
            <Button onClick={onClose} size="sm" type="button" variant="outline">
              {tSystem("common.close")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
