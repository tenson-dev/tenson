import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { validationMessage } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { Field, FieldLabel } from "@workspace/ui/components/field";
import { PasswordInput } from "@workspace/ui/components/password-input";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { AuthPageHeading } from "../../components/auth-page-heading";
import { FormFieldError } from "../../components/form-field-error";
import { TextFormField } from "../../components/text-form-field";
import { TurnstileWidget } from "../../components/turnstile-widget";
import { createAdminTranslator } from "../../i18n/messages";
import { apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { adminAuth } from "../../lib/auth-bootstrap";
import { isFieldInvalid } from "../../lib/form";
import { sanitizeRedirectTarget } from "../../lib/redirect";

const BUILD_TIME_TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "").trim();

interface LoginSearch {
  redirect?: string;
}

function createLoginSchema(requireCaptcha: boolean) {
  return z.object({
    username: z.string().trim().min(1, validationMessage("validation.usernameRequired")),
    password: z.string().min(1, validationMessage("validation.passwordRequired")),
    captchaToken: requireCaptcha
      ? z.string().min(1, validationMessage("validation.captchaSecurityRequired"))
      : z.string(),
  });
}

export const Route = createFileRoute("/_auth/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => {
    if (typeof search.redirect !== "string") {
      return {};
    }
    const safe = sanitizeRedirectTarget(search.redirect, "/");
    return safe === "/" ? {} : { redirect: safe };
  },
  beforeLoad: ({ context, search }) => {
    if (context.bootstrap) {
      throw redirect({ href: sanitizeRedirectTarget(search.redirect, "/") });
    }
  },
  loader: async () => {
    return adminAuth.getAuthConfig();
  },
  head: ({ match }) => ({
    meta: [{ title: createAdminTranslator(match.context.regional)("preferences.loginTitle") }],
  }),
  component: LoginPage,
});

function LoginPage() {
  const t = useTranslations("preferences");
  const search = Route.useSearch();
  const authConfig = Route.useLoaderData();
  const router = useRouter();
  const queryClient = useQueryClient();
  // Sign-in issues a new Session and does not use mutation idempotency keys.
  const loginAction = useApiAction(apiFetchClient);

  const turnstileSiteKey =
    authConfig.captcha.provider === "cloudflare-turnstile"
      ? (authConfig.captcha.siteKey ?? BUILD_TIME_TURNSTILE_SITE_KEY)
      : BUILD_TIME_TURNSTILE_SITE_KEY;

  const loginSchema = useMemo(
    () => createLoginSchema(Boolean(turnstileSiteKey)),
    [turnstileSiteKey],
  );

  const [captchaResetNonce, setCaptchaResetNonce] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const form = useForm({
    defaultValues: {
      username: "",
      password: "",
      captchaToken: "",
    },
    validators: {
      onSubmit: loginSchema,
    },
    onSubmit: async ({ value }) => {
      setErrorMessage(null);
      await loginAction.run(
        (api) =>
          api.POST("/api/auth/sign-in", {
            body: {
              username: value.username.trim(),
              password: value.password,
            },
            params: { header: { "x-captcha-response": value.captchaToken || undefined } },
          }),
        {
          fallbackError: "登录失败，请稍后重试。",
          networkError: "无法连接到认证服务，请确认后端服务运行正常。",
          notifyError: (message) => {
            setErrorMessage(message);
            if (turnstileSiteKey) {
              setCaptchaResetNonce((prev) => prev + 1);
            }
          },
          successMessage: "登录成功",
          onSuccess: async () => {
            queryClient.clear();
            const target = sanitizeRedirectTarget(search.redirect, "/");
            await router.navigate({ href: target, replace: true });
          },
        },
      );
    },
  });

  return (
    <>
      <AuthPageHeading description={t("loginDescription")} title={t("loginTitle")} />
      <section className="rounded-xl border bg-card p-6 shadow-xs">
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(isSubmitting) => (
            <form
              className="space-y-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void form.handleSubmit();
              }}
            >
              <form.Field name="username">
                {(field) => (
                  <TextFormField
                    field={field}
                    label="用户名"
                    autoComplete="username"
                    className="h-10"
                    disabled={isSubmitting}
                    id="login-username"
                    placeholder="请输入用户名"
                    required
                    type="text"
                  />
                )}
              </form.Field>

              <form.Field name="password">
                {(field) => {
                  const invalid = isFieldInvalid(field.state.meta);
                  return (
                    <Field className="gap-1.5" data-invalid={invalid || undefined}>
                      <div className="flex items-center justify-between">
                        <FieldLabel htmlFor="login-password" required>
                          密码
                        </FieldLabel>
                        <Link
                          className="text-xs font-medium text-primary hover:underline"
                          to="/forgot-password"
                        >
                          忘记密码？
                        </Link>
                      </div>
                      <PasswordInput
                        aria-invalid={invalid || undefined}
                        autoComplete="current-password"
                        disabled={isSubmitting}
                        inputId="login-password"
                        name={field.name}
                        onValueChange={(next) => field.handleChange(next)}
                        placeholder="请输入密码"
                        size="lg"
                        value={field.state.value}
                      />
                      {invalid ? (
                        <FormFieldError
                          className="text-xs"
                          errors={field.state.meta.errors}
                          value={field.state.value}
                        />
                      ) : null}
                    </Field>
                  );
                }}
              </form.Field>

              {turnstileSiteKey ? (
                <form.Field name="captchaToken">
                  {(field) => {
                    const invalid = isFieldInvalid(field.state.meta);
                    return (
                      <Field className="gap-1.5" data-invalid={invalid || undefined}>
                        <TurnstileWidget
                          onTokenChange={(token) => field.handleChange(token)}
                          resetNonce={captchaResetNonce}
                          siteKey={turnstileSiteKey}
                        />
                        {invalid ? (
                          <FormFieldError
                            className="text-xs"
                            errors={field.state.meta.errors}
                            value={field.state.value}
                          />
                        ) : null}
                      </Field>
                    );
                  }}
                </form.Field>
              ) : null}

              {errorMessage ? (
                <div
                  className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  role="alert"
                >
                  {errorMessage}
                </div>
              ) : null}

              <Button className="w-full" disabled={isSubmitting} type="submit">
                {isSubmitting ? "正在登录..." : "登录"}
              </Button>

              <p className="text-center text-xs text-muted-foreground">
                本系统已关闭自助注册，如需开通用户权限请联系系统管理员。
              </p>
            </form>
          )}
        </form.Subscribe>
      </section>
    </>
  );
}
