import { useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  useHydrated,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import { useTranslations } from "use-intl";

import { formValidation, useAdminForm } from "../../components/admin-form";
import { AuthPageHeading } from "../../components/auth-page-heading";
import { createAdminTranslator } from "../../i18n/messages";
import { useApiAction } from "../../lib/api-action";
import { resetPasswordFormSchema } from "../../lib/password-form";

export const Route = createFileRoute("/_auth/reset-password")({
  head: ({ match }) => ({
    meta: [{ title: createAdminTranslator(match.context.regional)("auth.resetPasswordTitle") }],
  }),
  component: ResetPasswordPage,
});

function ResetPasswordForm({ token }: { token: string }) {
  const t = useTranslations("auth");
  const action = useApiAction();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const form = useAdminForm({
    defaultValues: { newPassword: "", confirmPassword: "" },
    ...formValidation(resetPasswordFormSchema),
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.POST("/api/auth/reset-password", {
            body: { token, newPassword: value.newPassword },
          }),
        {
          fallbackError: t("resetFailed"),
          successMessage: t("resetSuccess"),
          onSuccess: async () => {
            queryClient.clear();
            await navigate({ to: "/login", replace: true });
          },
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Form className="space-y-4" blocked={action.pending}>
        <form.AppField name="newPassword">
          {(field) => (
            <field.Password
              required
              description={t("passwordRequirements")}
              disabled={action.pending}
              id="reset-new-password"
              label={t("newPassword")}
            />
          )}
        </form.AppField>
        <form.AppField name="confirmPassword">
          {(field) => (
            <field.Password
              required
              disabled={action.pending}
              id="reset-confirm-password"
              label={t("confirmNewPassword")}
            />
          )}
        </form.AppField>
        <Button className="w-full" disabled={action.pending} type="submit">
          {action.pending ? t("resetting") : t("resetPasswordTitle")}
        </Button>
      </form.Form>
    </form.AppForm>
  );
}

function ResetPasswordPage() {
  const t = useTranslations("auth");
  const hydrated = useHydrated();
  const fragment = useLocation({ select: (location) => location.hash });
  const token = new URLSearchParams(fragment.replace(/^#/, "")).get("token");

  return (
    <>
      <AuthPageHeading title={t("resetPasswordTitle")} />
      <section className="space-y-4 rounded-xl border bg-card p-6 shadow-xs">
        {/* The reset credential lives in the fragment, which the server cannot read. */}
        {hydrated &&
          (token ? (
            <ResetPasswordForm token={token} />
          ) : (
            <Alert>
              <AlertDescription>{t("invalidResetLink")}</AlertDescription>
            </Alert>
          ))}
        <Link
          className="block text-center text-sm font-medium text-primary hover:underline"
          to="/forgot-password"
        >
          {t("requestNewLink")}
        </Link>
      </section>
    </>
  );
}
