import { useForm } from "@tanstack/react-form";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { FieldDescription, FieldTitle } from "@workspace/ui/components/field";
import { Switch } from "@workspace/ui/components/switch";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api-action";
import { changePasswordFormSchema } from "../../lib/password-form";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { PasswordField } from "./password-field";

export function ChangePasswordPanel({ readOnly }: { readOnly: boolean }) {
  const t = useTranslations("account");
  const auth = useTranslations("auth");
  const action = useApiAction();
  const disabled = readOnly || action.pending;
  const form = useForm({
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
      revokeOtherSessions: true,
    },
    validators: { onSubmit: changePasswordFormSchema },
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
          onSuccess: () => form.reset(),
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
        <form
          className="space-y-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <form.Field name="currentPassword">
            {(field) => (
              <PasswordField
                current
                disabled={disabled}
                id="current-password"
                label={t("currentPassword")}
                meta={field.state.meta}
                name={field.name}
                onValueChange={field.handleChange}
                value={field.state.value}
              />
            )}
          </form.Field>
          <form.Field name="newPassword">
            {(field) => (
              <PasswordField
                description={auth("passwordRequirements")}
                disabled={disabled}
                id="new-password"
                label={auth("newPassword")}
                meta={field.state.meta}
                name={field.name}
                onValueChange={field.handleChange}
                value={field.state.value}
              />
            )}
          </form.Field>
          <form.Field name="confirmPassword">
            {(field) => (
              <PasswordField
                disabled={disabled}
                id="confirm-new-password"
                label={auth("confirmNewPassword")}
                meta={field.state.meta}
                name={field.name}
                onValueChange={field.handleChange}
                value={field.state.value}
              />
            )}
          </form.Field>
          <form.Field name="revokeOtherSessions">
            {(field) => (
              <div className="flex items-center justify-between gap-4 rounded-xl border bg-muted/30 px-4 py-3">
                <div className="space-y-1">
                  <FieldTitle id="revoke-other-devices-label">{t("revokeOther")}</FieldTitle>
                  <FieldDescription id="revoke-other-devices-description">
                    {t("staySignedIn")}
                  </FieldDescription>
                </div>
                <Switch
                  aria-describedby="revoke-other-devices-description"
                  aria-labelledby="revoke-other-devices-label"
                  checked={field.state.value}
                  disabled={disabled}
                  onCheckedChange={field.handleChange}
                />
              </div>
            )}
          </form.Field>
          <Button disabled={disabled} type="submit">
            {action.pending ? t("changing") : t("password")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
