import { useRouter } from "@tanstack/react-router";
import { nameFieldSchema, optionalPhoneInputSchema } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api-action";
import type { DashboardSession } from "../../lib/auth-bootstrap";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm } from "../admin-form";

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
  const t = useTranslations("account");
  const router = useRouter();
  const action = useApiAction();
  const form = useAdminForm({
    defaultValues: { name: profile.name, phone: "" },
    ...formValidation(profileSchema),
    onSubmit: async ({ value }) => {
      const saved = await action.run(
        (api) =>
          api.PATCH("/api/me/profile", {
            body: { name: value.name.trim(), phone: value.phone.trim() || undefined },
          }),
        {
          fallbackError: t("saveFailed"),
          successMessage: t("saved"),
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
        fallbackError: t("removePhoneFailed"),
        successMessage: t("phoneRemoved"),
        invalidateKeys: INVALIDATE_SCOPES.meProfile,
        onSuccess: () => form.setFieldValue("phone", ""),
      },
    );
    if (saved) await router.invalidate();
  }

  return (
    <form.AppForm>
      <form.Form className="space-y-5" blocked={disabled} protectUnsaved>
        <form.AppField name="name">
          {(field) => (
            <field.Text
              autoComplete="name"
              disabled={disabled}
              id="profile-name"
              label={t("name")}
              required
            />
          )}
        </form.AppField>
        <form.AppField name="phone">
          {(field) => (
            <field.Phone
              id="profile-phone"
              label={t("phone")}
              fieldClassName="gap-3"
              disabled={disabled}
              placeholder={profile.hasPhone ? t("newPhonePlaceholder") : t("phonePlaceholder")}
              description={
                profile.hasPhone
                  ? t("keepPhone", { phone: profile.phoneMasked ?? t("phoneExisting") })
                  : t("phoneDescription")
              }
              showFlags
              labelAction={
                profile.hasPhone ? (
                  <Button
                    disabled={disabled}
                    onClick={() => void removePhone()}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    {t("removePhone")}
                  </Button>
                ) : undefined
              }
            />
          )}
        </form.AppField>
        <form.Subscribe
          selector={(state) =>
            state.values.name.trim() === profile.name && !state.values.phone.trim()
          }
        >
          {(unchanged) => (
            <Button disabled={disabled || unchanged} type="submit">
              {action.pending ? t("saving") : t("saveProfile")}
            </Button>
          )}
        </form.Subscribe>
      </form.Form>
    </form.AppForm>
  );
}

export function ProfilePanel({
  profile,
  readOnly,
}: {
  profile: DashboardSession;
  readOnly: boolean;
}) {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("account");
  const shell = useTranslations("shell");
  return (
    <div className="grid max-w-5xl items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(19rem,0.7fr)]">
      <Card>
        <CardHeader>
          <CardTitle>{t("profile")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ProfileForm profile={profile} readOnly={readOnly} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("identity")}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
            <IdentityValue label={t("loginUsername")}>{profile.username}</IdentityValue>
            <IdentityValue label={t("email")}>{profile.email}</IdentityValue>
            <IdentityValue label={t("department")}>
              {profile.departmentName ?? t("unassigned")}
            </IdentityValue>
            <IdentityValue label={t("role")}>
              {profile.roleNames.join(shell("roleSeparator")) || t("unassigned")}
            </IdentityValue>
            <IdentityValue label={t("createdAt")}>
              {formatDateTime(profile.createdAt)}
            </IdentityValue>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
