import { useForm } from "@tanstack/react-form";
import type { ApiComponents } from "@workspace/api-client";
import { type DeptTreeNode, DeptTreeSelect } from "@workspace/ui/blocks/dept-tree-select";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { PasswordInput } from "@workspace/ui/components/password-input";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { toast } from "@workspace/ui/components/toast";
import { z } from "zod";

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { FormDialog } from "../form-dialog";
import { QueryErrorAlert } from "../query-error-alert";

export type UserItem = ApiComponents["schemas"]["UserItem"];
export type AssignableRole = ApiComponents["schemas"]["RoleItem"];

function toggleId(list: number[], id: number): number[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, "登录用户名至少 3 个字符")
    .max(30, "登录用户名最多 30 个字符")
    .regex(/^[a-zA-Z0-9_.-]+$/, "登录用户名仅允许字母、数字、下划线、点或连字符"),
  name: z.string().trim().min(1, "请输入姓名").max(100, "姓名不能超过 100 个字符"),
  email: z.string().trim().pipe(z.email("请输入有效的邮箱地址")),
  phone: z.string().trim().max(32, "手机号长度不能超过 32 个字符"),
  password: z.string().min(8, "初始密码至少 8 位"),
  deptId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, "新增用户必须选择归属部门"),
  roleIds: z.array(z.number()),
});

const editUserSchema = z.object({
  name: z.string().trim().min(1, "请输入姓名").max(100, "姓名不能超过 100 个字符"),
  email: z.string().trim().pipe(z.email("请输入有效的邮箱地址")),
  phone: z.string().trim().max(32, "手机号长度不能超过 32 个字符"),
  clearPhone: z.boolean(),
  deptId: z
    .number()
    .int()
    .positive()
    .nullable()
    .refine((value) => value !== null, "归属部门不能为空"),
  roleIds: z.array(z.number()),
});

const resetPasswordSchema = z.object({
  newPassword: z.string().min(8, "新密码至少 8 位"),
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
          fallbackError: "创建用户失败",
          successMessage: "用户创建成功",
          invalidateKeys: INVALIDATE_SCOPES.users,
          onSuccess: () => onOpenChange(false),
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-xl"
      description="新用户必须归属于唯一部门，且仅允许分配当前操作者权限范围内的角色。"
      onOpenChange={onOpenChange}
      onSubmit={() => form.handleSubmit()}
      open={open}
      pending={action.pending}
      submitLabel="确认新增"
      submitPendingLabel="创建中..."
      title="新增用户"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="username">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="user-create-username" required>
                  登录用户名
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="user-create-username"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如 zhangsan"
                  value={field.state.value}
                />
                <FieldDescription className="text-xs">
                  用于登录，3-30 位字母、数字或 ._-，创建后不可修改
                </FieldDescription>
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
                <FieldLabel htmlFor="user-create-name" required>
                  姓名
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="user-create-name"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如 张三"
                  value={field.state.value}
                />
                <FieldDescription className="text-xs">系统内展示名称</FieldDescription>
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="email">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="user-create-email" required>
                  邮箱
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="user-create-email"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如 zhangsan@example.com"
                  type="email"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="password">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="user-create-password" required>
                  初始密码（至少 8 位）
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
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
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
              <FieldLabel htmlFor="user-create-phone">手机号（可选）</FieldLabel>
              <Input
                aria-invalid={invalid || undefined}
                id="user-create-phone"
                name={field.name}
                onBlur={field.handleBlur}
                onChange={(event) => field.handleChange(event.target.value)}
                placeholder="例如 13812348888"
                type="tel"
                value={field.state.value}
              />
              {invalid ? (
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
              ) : null}
            </Field>
          );
        }}
      </form.Field>

      <form.Field name="deptId">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldTitle required>归属部门</FieldTitle>
              <DeptTreeSelect
                mode="single"
                nodes={deptTreeOptions}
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

      <form.Field name="roleIds">
        {(field) => (
          <Field className="gap-1.5">
            <FieldTitle>分配角色（可多选）</FieldTitle>
            <div className="flex flex-wrap gap-2 rounded-lg border p-3">
              {assignableRoles.map((role) => {
                const checkboxId = `user-create-role-${role.id}`;
                return (
                  <label
                    className="flex cursor-pointer items-center gap-1.5 text-xs"
                    htmlFor={checkboxId}
                    key={role.id}
                  >
                    <Checkbox
                      checked={field.state.value.includes(role.id)}
                      id={checkboxId}
                      onCheckedChange={() => field.handleChange((prev) => toggleId(prev, role.id))}
                    />
                    <span>{role.name}</span>
                  </label>
                );
              })}
            </div>
          </Field>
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
          fallbackError: "更新用户失败",
          successMessage: "用户信息已更新，权限快照已同步刷新",
          invalidateKeys: INVALIDATE_SCOPES.users,
          onSuccess: onClose,
        },
      );
    },
  });

  return (
    <FormDialog
      contentClassName="sm:max-w-xl"
      description={target.username ? `登录用户名：${target.username}（创建后不可修改）` : undefined}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      onSubmit={() => form.handleSubmit()}
      open
      pending={action.pending}
      submitLabel="保存修改"
      title={`编辑用户：${target.name}`}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="name">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="user-edit-name" required>
                  姓名
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="user-edit-name"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如 张三"
                  value={field.state.value}
                />
                {invalid ? (
                  <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
                ) : null}
              </Field>
            );
          }}
        </form.Field>

        <form.Field name="email">
          {(field) => {
            const invalid = isFieldInvalid(field.state.meta);
            return (
              <Field className="gap-1.5" data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="user-edit-email" required>
                  邮箱
                </FieldLabel>
                <Input
                  aria-invalid={invalid || undefined}
                  id="user-edit-email"
                  name={field.name}
                  onBlur={field.handleBlur}
                  onChange={(event) => field.handleChange(event.target.value)}
                  placeholder="例如 zhangsan@example.com"
                  type="email"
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

      <form.Subscribe selector={(state) => state.values.clearPhone}>
        {(clearPhone) => (
          <form.Field name="phone">
            {(field) => {
              const invalid = isFieldInvalid(field.state.meta);
              return (
                <Field className="gap-1.5" data-invalid={invalid || undefined}>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="user-edit-phone">手机号（可选，留空保持不变）</FieldLabel>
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
                            <span>清空手机号</span>
                          </label>
                        )}
                      </form.Field>
                    ) : null}
                  </div>
                  <Input
                    aria-invalid={invalid || undefined}
                    disabled={clearPhone}
                    id="user-edit-phone"
                    name={field.name}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    placeholder={
                      target.phoneMasked
                        ? `当前 ${target.phoneMasked}，输入新手机号以覆盖`
                        : "例如 13812348888"
                    }
                    type="tel"
                    value={field.state.value}
                  />
                  {invalid ? (
                    <FieldError
                      className="text-xs"
                      errors={toFieldErrors(field.state.meta.errors)}
                    />
                  ) : null}
                </Field>
              );
            }}
          </form.Field>
        )}
      </form.Subscribe>

      <form.Field name="deptId">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldTitle required>归属部门（调岗将即时刷新权限快照）</FieldTitle>
              <DeptTreeSelect
                mode="single"
                nodes={deptTreeOptions}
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

      <form.Field name="roleIds">
        {(field) => (
          <Field className="gap-1.5">
            <FieldTitle>分配角色</FieldTitle>
            <div className="flex flex-wrap gap-2 rounded-lg border p-3">
              {assignableRoles.map((role) => {
                const checkboxId = `user-edit-role-${role.id}`;
                return (
                  <label
                    className="flex cursor-pointer items-center gap-1.5 text-xs"
                    htmlFor={checkboxId}
                    key={role.id}
                  >
                    <Checkbox
                      checked={field.state.value.includes(role.id)}
                      id={checkboxId}
                      onCheckedChange={() => field.handleChange((prev) => toggleId(prev, role.id))}
                    />
                    <span>{role.name}</span>
                  </label>
                );
              })}
            </div>
          </Field>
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
          fallbackError: "重置密码失败",
          successMessage: `已重置用户「${target.name}」的登录密码`,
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
      submitLabel="确认重置"
      submitPendingLabel="提交中..."
      title={`重置密码：${target.name}`}
    >
      <form.Field name="newPassword">
        {(field) => {
          const invalid = isFieldInvalid(field.state.meta);
          return (
            <Field className="gap-1.5" data-invalid={invalid || undefined}>
              <FieldLabel htmlFor="user-reset-password" required>
                新密码（至少 8 位）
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
                <FieldError className="text-xs" errors={toFieldErrors(field.state.meta.errors)} />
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
      toast.success("已复制手机号");
    } catch {
      toast.error("复制失败，请手动复制");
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
          <DialogTitle>{`查看明文手机号：${target?.name ?? ""}`}</DialogTitle>
          <DialogDescription>
            此次敏感字段明文查看已自动写入操作审计日志（system:user:view-phone）。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {revealQuery.isPending ? (
            <Skeleton className="h-12 w-full rounded-lg" />
          ) : revealQuery.isError ? (
            <QueryErrorAlert
              message="解密查看手机号失败，请检查权限或稍后重试。"
              onRetry={() => void revealQuery.refetch()}
            />
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
              <span className="font-mono text-base font-semibold tracking-wide">
                {revealedPhone ?? "未设置手机号"}
              </span>
              {revealedPhone ? (
                <Button onClick={() => void handleCopy()} size="xs" type="button" variant="outline">
                  复制
                </Button>
              ) : null}
            </div>
          )}

          <div className="flex justify-end">
            <Button onClick={onClose} size="sm" type="button" variant="outline">
              关闭
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
