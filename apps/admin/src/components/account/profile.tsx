import { useForm } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import { nameFieldSchema, optionalPhoneInputSchema } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Field, FieldDescription, FieldError, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import type { ReactNode } from "react";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import type { DashboardSession } from "../../lib/auth-bootstrap";
import { formatDateTime } from "../../lib/date";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";

const profileSchema = z.object({
  name: nameFieldSchema,
  phone: optionalPhoneInputSchema,
});

function IdentityValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium wrap-anywhere">{children}</dd>
    </div>
  );
}

function ProfileForm({ profile, readOnly }: { profile: DashboardSession; readOnly: boolean }) {
  const router = useRouter();
  const action = useApiAction();
  const form = useForm({
    defaultValues: { name: profile.name, phone: "" },
    validators: { onSubmit: profileSchema },
    onSubmit: async ({ value }) => {
      const saved = await action.run(
        (api) =>
          api.PATCH("/api/me/profile", {
            body: { name: value.name.trim(), phone: value.phone.trim() || undefined },
          }),
        {
          fallbackError: "保存个人资料失败",
          successMessage: "个人资料已保存",
          invalidateKeys: INVALIDATE_SCOPES.meProfile,
          onSuccess: (data) => {
            if (data) form.reset({ name: data.name, phone: "" });
          },
        },
      );
      if (saved) await router.invalidate();
    },
  });
  const disabled = readOnly || action.pending;

  async function removePhone() {
    const saved = await action.run(
      (api) => api.PATCH("/api/me/profile", { body: { phone: null } }),
      {
        fallbackError: "清空手机号失败",
        successMessage: "手机号已清空",
        invalidateKeys: INVALIDATE_SCOPES.meProfile,
        onSuccess: () => form.setFieldValue("phone", ""),
      },
    );
    if (saved) await router.invalidate();
  }

  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="name">
        {(field) => (
          <Field data-invalid={isFieldInvalid(field.state.meta) || undefined}>
            <FieldLabel htmlFor="profile-name" required>
              姓名
            </FieldLabel>
            <Input
              aria-invalid={isFieldInvalid(field.state.meta) || undefined}
              autoComplete="name"
              disabled={disabled}
              id="profile-name"
              name={field.name}
              onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.target.value)}
              value={field.state.value}
            />
            <FieldError errors={toFieldErrors(field.state.meta.errors)} />
          </Field>
        )}
      </form.Field>
      <form.Field name="phone">
        {(field) => (
          <Field data-invalid={isFieldInvalid(field.state.meta) || undefined}>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="profile-phone">手机号</FieldLabel>
              {profile.hasPhone && (
                <Button
                  disabled={disabled}
                  onClick={() => void removePhone()}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  清空手机号
                </Button>
              )}
            </div>
            <Input
              aria-describedby="profile-phone-description"
              aria-invalid={isFieldInvalid(field.state.meta) || undefined}
              autoComplete="tel"
              disabled={disabled}
              id="profile-phone"
              name={field.name}
              onBlur={field.handleBlur}
              onChange={(event) => field.handleChange(event.target.value)}
              placeholder={profile.hasPhone ? "输入新手机号" : "输入手机号"}
              type="tel"
              value={field.state.value}
            />
            <FieldDescription id="profile-phone-description">
              {profile.hasPhone
                ? `已绑定 ${profile.phoneMasked ?? "手机号"}，留空保留现有号码。`
                : "未绑定手机号"}
            </FieldDescription>
            <FieldError errors={toFieldErrors(field.state.meta.errors)} />
          </Field>
        )}
      </form.Field>
      <form.Subscribe
        selector={(state) =>
          state.values.name.trim() === profile.name && !state.values.phone.trim()
        }
      >
        {(unchanged) => (
          <Button disabled={disabled || unchanged} type="submit">
            {action.pending ? "保存中…" : "保存资料"}
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}

export function ProfilePanel({
  profile,
  readOnly,
}: {
  profile: DashboardSession;
  readOnly: boolean;
}) {
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,0.7fr)]">
      <Card>
        <CardHeader>
          <CardTitle>基本资料</CardTitle>
        </CardHeader>
        <CardContent>
          <ProfileForm profile={profile} readOnly={readOnly} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>身份信息</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
            <IdentityValue label="登录用户名">{profile.username ?? "—"}</IdentityValue>
            <IdentityValue label="邮箱">{profile.email}</IdentityValue>
            <IdentityValue label="所属部门">{profile.departmentName ?? "未分配"}</IdentityValue>
            <IdentityValue label="角色">{profile.roleNames.join("、") || "未分配"}</IdentityValue>
            <IdentityValue label="创建时间">{formatDateTime(profile.createdAt)}</IdentityValue>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
