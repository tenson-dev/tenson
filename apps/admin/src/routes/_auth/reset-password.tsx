import { useForm } from "@tanstack/react-form";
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

import { PasswordField } from "../../components/account/password-field";
import { AuthPageHeading } from "../../components/auth-page-heading";
import { createAdminTranslator } from "../../i18n/messages";
import { useApiAction } from "../../lib/api-action";
import { resetPasswordFormSchema } from "../../lib/password-form";

export const Route = createFileRoute("/_auth/reset-password")({
  head: ({ match }) => ({
    meta: [
      { title: createAdminTranslator(match.context.regional)("preferences.resetPasswordTitle") },
    ],
  }),
  component: ResetPasswordPage,
});

function ResetPasswordForm({ token }: { token: string }) {
  const action = useApiAction();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const form = useForm({
    defaultValues: { newPassword: "", confirmPassword: "" },
    validators: { onSubmit: resetPasswordFormSchema },
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.POST("/api/auth/reset-password", {
            body: { token, newPassword: value.newPassword },
          }),
        {
          fallbackError: "重置密码失败",
          successMessage: "密码已重置，请使用新密码登录",
          onSuccess: async () => {
            queryClient.clear();
            await navigate({ to: "/login", replace: true });
          },
        },
      );
    },
  });

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <form.Field name="newPassword">
        {(field) => (
          <PasswordField
            description="至少 8 个字符，包含字母和数字。"
            disabled={action.pending}
            id="reset-new-password"
            label="新密码"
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
            disabled={action.pending}
            id="reset-confirm-password"
            label="确认新密码"
            meta={field.state.meta}
            name={field.name}
            onValueChange={field.handleChange}
            value={field.state.value}
          />
        )}
      </form.Field>
      <Button className="w-full" disabled={action.pending} type="submit">
        {action.pending ? "重置中…" : "重置密码"}
      </Button>
    </form>
  );
}

function ResetPasswordPage() {
  const t = useTranslations("preferences");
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
              <AlertDescription>重置链接无效，请重新申请。</AlertDescription>
            </Alert>
          ))}
        <Link
          className="block text-center text-sm font-medium text-primary hover:underline"
          to="/forgot-password"
        >
          重新申请重置链接
        </Link>
      </section>
    </>
  );
}
