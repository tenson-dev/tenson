import { createFileRoute, Link } from "@tanstack/react-router";
import { validationMessage } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { AuthCaptcha, captchaRequired } from "../../components/auth/auth-captcha";
import { AuthPageHeading } from "../../components/auth/auth-page-heading";
import { formValidation, useAdminForm } from "../../components/form/admin-form";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { useApiAction } from "../../lib/api/api-action";
import { adminAuth } from "../../lib/auth/auth-bootstrap";

export const Route = createFileRoute("/_auth/forgot-password")({
  loader: () => adminAuth.getAuthConfig(),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "auth.forgotPasswordTitle") }],
  }),
  component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
  const t = useTranslations("auth");
  const { captcha, mailConfigured } = Route.useLoaderData();
  const requireCaptcha = captchaRequired(captcha);
  const action = useApiAction();
  const [submitted, setSubmitted] = useState(false);
  const [captchaReset, setCaptchaReset] = useState(0);
  const form = useAdminForm({
    defaultValues: { email: "", captchaToken: "" },
    ...formValidation(
      z.object({
        email: z
          .string()
          .trim()
          .pipe(z.email(validationMessage("validation.emailInvalid"))),
        captchaToken: requireCaptcha
          ? z.string().min(1, validationMessage("validation.captchaRequired"))
          : z.string(),
      }),
    ),
    onSubmit: async ({ value }) => {
      const sent = await action.run(
        (api) =>
          api.POST("/api/auth/forgot-password", {
            body: { email: value.email.trim() },
            params: { header: { "x-captcha-response": value.captchaToken || undefined } },
          }),
        { fallbackError: t("recoveryFailed") },
      );
      if (sent) {
        setSubmitted(true);
      } else if (requireCaptcha) {
        form.setFieldValue("captchaToken", "");
        setCaptchaReset((nonce) => nonce + 1);
      }
    },
  });

  return (
    <>
      <AuthPageHeading
        title={t("forgotPasswordTitle")}
        description={mailConfigured ? t("forgotPasswordDescription") : t("contactForReset")}
      />
      <section className="space-y-4 rounded-xl border bg-card p-6 shadow-xs">
        {!mailConfigured ? null : submitted ? (
          <output className="block text-sm text-muted-foreground">{t("recoverySubmitted")}</output>
        ) : (
          <form.AppForm>
            <form.Form className="space-y-4" blocked={action.pending}>
              <form.AppField name="email">
                {(field) => (
                  <field.Text
                    autoComplete="email"
                    className="h-10"
                    disabled={action.pending}
                    id="recovery-email"
                    label={t("email")}
                    required
                    type="email"
                  />
                )}
              </form.AppField>
              {requireCaptcha && (
                <form.AppField name="captchaToken">
                  {(field) => (
                    <field.Control group>
                      {() => (
                        <AuthCaptcha
                          onTokenChange={field.handleChange}
                          resetNonce={captchaReset}
                          captcha={captcha}
                        />
                      )}
                    </field.Control>
                  )}
                </form.AppField>
              )}
              <Button className="w-full" disabled={action.pending} type="submit">
                {action.pending ? t("sending") : t("sendReset")}
              </Button>
            </form.Form>
          </form.AppForm>
        )}
        <Link
          className="block text-center text-sm font-medium text-primary hover:underline"
          to="/login"
        >
          {t("backToLogin")}
        </Link>
      </section>
    </>
  );
}
