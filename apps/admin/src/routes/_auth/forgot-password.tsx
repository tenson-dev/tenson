import { useForm } from "@tanstack/react-form";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { useState } from "react";
import { z } from "zod";

import { AuthPageHeading } from "../../components/auth-page-heading";
import { TurnstileWidget } from "../../components/turnstile-widget";
import { useApiAction } from "../../lib/api-action";
import { adminAuth } from "../../lib/auth-bootstrap";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";

export const Route = createFileRoute("/_auth/forgot-password")({
  loader: () => adminAuth.getAuthConfig(),
  component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
  const { captcha } = Route.useLoaderData();
  const siteKey = captcha.provider === "cloudflare-turnstile" ? captcha.siteKey : null;
  const action = useApiAction();
  const [submitted, setSubmitted] = useState(false);
  const [captchaReset, setCaptchaReset] = useState(0);
  const form = useForm({
    defaultValues: { email: "", captchaToken: "" },
    validators: {
      onSubmit: z.object({
        email: z.string().trim().pipe(z.email("请输入合法的邮箱地址")),
        captchaToken: siteKey ? z.string().min(1, "请先完成人机验证") : z.string(),
      }),
    },
    onSubmit: async ({ value }) => {
      const sent = await action.run(
        (api) =>
          api.POST("/api/auth-recovery/forgot-password", {
            body: { email: value.email.trim() },
            headers: value.captchaToken ? { "x-captcha-response": value.captchaToken } : undefined,
          }),
        { fallbackError: "无法提交重置申请，请稍后重试" },
      );
      if (sent) {
        setSubmitted(true);
      } else if (siteKey) {
        form.setFieldValue("captchaToken", "");
        setCaptchaReset((nonce) => nonce + 1);
      }
    },
  });

  return (
    <>
      <AuthPageHeading title="找回密码" description="输入绑定邮箱，获取密码重置链接。" />
      <section className="space-y-4 rounded-xl border bg-card p-6 shadow-xs">
        {submitted ? (
          <output className="block text-sm text-muted-foreground">
            申请已提交。如果该邮箱可以用来找回密码，您将收到一封重置邮件。
          </output>
        ) : (
          <form
            className="space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void form.handleSubmit();
            }}
          >
            <form.Field name="email">
              {(field) => (
                <Field data-invalid={isFieldInvalid(field.state.meta) || undefined}>
                  <FieldLabel htmlFor="recovery-email" required>
                    邮箱
                  </FieldLabel>
                  <Input
                    aria-invalid={isFieldInvalid(field.state.meta) || undefined}
                    autoComplete="email"
                    className="h-10"
                    disabled={action.pending}
                    id="recovery-email"
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    type="email"
                    value={field.state.value}
                  />
                  <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                </Field>
              )}
            </form.Field>
            {siteKey && (
              <form.Field name="captchaToken">
                {(field) => (
                  <Field>
                    <TurnstileWidget
                      onTokenChange={field.handleChange}
                      resetNonce={captchaReset}
                      siteKey={siteKey}
                    />
                    <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                  </Field>
                )}
              </form.Field>
            )}
            <Button className="w-full" disabled={action.pending} type="submit">
              {action.pending ? "提交中…" : "发送重置邮件"}
            </Button>
          </form>
        )}
        <Link
          className="block text-center text-sm font-medium text-primary hover:underline"
          to="/login"
        >
          返回登录
        </Link>
      </section>
    </>
  );
}
