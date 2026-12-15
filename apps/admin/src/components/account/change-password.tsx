import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api-action";
import { createChangePasswordFormSchema } from "../../lib/password-form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm } from "../admin-form";

export function ChangePasswordPanel({
  readOnly,
  passwordMinLength,
  onChanged,
}: {
  readOnly: boolean;
  passwordMinLength: number;
  onChanged?: () => void | Promise<void>;
}) {
  const t = useTranslations("account");
  const auth = useTranslations("auth");
  const action = useApiAction();
  const disabled = readOnly || action.pending;
  const form = useAdminForm({
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
      revokeOtherSessions: true,
    },
    ...formValidation(createChangePasswordFormSchema(passwordMinLength)),
    onSubmit: async ({ value }) => {
      const { currentPassword, newPassword, revokeOtherSessions } = value;
      await action.run(
        (api) =>
          api.POST("/api/me/password", {
            body: { currentPassword, newPassword, revokeOtherSessions },
          }),
        {
          fallbackError: t("passwordFailed"),
          successMessage: t("passwordChanged"),
          invalidateKeys: INVALIDATE_SCOPES.meSessions,
          onSuccess: async () => {
            form.reset();
            await onChanged?.();
          },
        },
      );
    },
  });

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>{t("updatePasswordTitle")}</CardTitle>
      </CardHeader>
      <CardContent>
        <form.AppForm>
          <form.Form className="space-y-5" blocked={disabled} protectUnsaved>
            <form.AppField name="currentPassword">
              {(field) => (
                <field.Password
                  required
                  autoComplete="current-password"
                  disabled={disabled}
                  id="current-password"
                  label={t("currentPassword")}
                />
              )}
            </form.AppField>
            <form.AppField name="newPassword">
              {(field) => (
                <field.Password
                  required
                  description={auth("passwordRequirements", { min: passwordMinLength })}
                  disabled={disabled}
                  id="new-password"
                  label={auth("newPassword")}
                />
              )}
            </form.AppField>
            <form.AppField name="confirmPassword">
              {(field) => (
                <field.Password
                  required
                  disabled={disabled}
                  id="confirm-new-password"
                  label={auth("confirmNewPassword")}
                />
              )}
            </form.AppField>
            <form.AppField name="revokeOtherSessions">
              {(field) => (
                <field.Switch
                  id="revoke-other-devices"
                  label={t("revokeOther")}
                  description={t("staySignedIn")}
                  disabled={disabled}
                  fieldClassName="justify-between gap-4 rounded-xl border bg-muted/30 px-4 py-3"
                />
              )}
            </form.AppField>
            <Button disabled={disabled} type="submit">
              {action.pending ? t("changing") : t("password")}
            </Button>
          </form.Form>
        </form.AppForm>
      </CardContent>
    </Card>
  );
}
