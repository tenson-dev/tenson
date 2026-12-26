import { User02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import { nameFieldSchema, optionalPhoneInputSchema } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useApiAction } from "../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import type { DashboardSession } from "../../lib/auth/auth-bootstrap";
import { formValidation, useAdminForm } from "../form/admin-form";

const profileSchema = z.object({
  name: nameFieldSchema,
  phone: optionalPhoneInputSchema,
});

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
            <div className="flex justify-end pt-1">
              <Button disabled={disabled || unchanged} type="submit">
                {action.pending ? t("saving") : t("saveProfile")}
              </Button>
            </div>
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
  const t = useTranslations("account");

  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
          <HugeiconsIcon aria-hidden="true" className="size-4" icon={User02Icon} />
        </div>
        <div className="min-w-0 space-y-1">
          <CardTitle>{t("profile")}</CardTitle>
          <CardDescription>{t("profileDescription")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ProfileForm profile={profile} readOnly={readOnly} />
      </CardContent>
    </Card>
  );
}
