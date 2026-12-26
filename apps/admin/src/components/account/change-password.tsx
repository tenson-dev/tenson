import { LockPasswordIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { createChangePasswordFormSchema } from "../../lib/auth/password-form";
import { formValidation, useAdminForm } from "../form/admin-form";

export function ChangePasswordPanel({
  readOnly,
  passwordMinLength,
  hasPassword = true,
  onChanged,
}: {
  readOnly: boolean;
  passwordMinLength: number;
  hasPassword?: boolean;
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
    <Card>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
          <HugeiconsIcon aria-hidden="true" className="size-4" icon={LockPasswordIcon} />
        </div>
        <div className="min-w-0 space-y-1">
          <CardTitle>{t("updatePasswordTitle")}</CardTitle>
          <CardDescription>{t("updatePasswordDescription")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {!hasPassword ? (
          <Alert>
            <AlertDescription>{t("ssoOnlyPasswordNotice")}</AlertDescription>
          </Alert>
        ) : (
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
              <div className="grid gap-5 sm:grid-cols-2">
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
              </div>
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
              <div className="flex justify-end pt-1">
                <Button disabled={disabled} type="submit">
                  {action.pending ? t("changing") : t("password")}
                </Button>
              </div>
            </form.Form>
          </form.AppForm>
        )}
      </CardContent>
    </Card>
  );
}
