import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { PasswordInput } from "@workspace/ui/components/password-input";
import { toast } from "@workspace/ui/components/toast";
import { useMemo, useState } from "react";
import { z } from "zod";

import { AuthPageHeading } from "../../components/auth-page-heading";
import { TurnstileWidget } from "../../components/turnstile-widget";
import { adminAuth } from "../../lib/auth-bootstrap";
import { authClient } from "../../lib/auth-client";
import { isFieldInvalid, toFieldErrors } from "../../lib/form";
import { sanitizeRedirectTarget } from "../../lib/redirect";

const BUILD_TIME_TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "").trim();

interface LoginSearch {
  redirect?: string;
}

function createLoginSchema(requireCaptcha: boolean) {
  return z.object({
    username: z.string().trim().min(1, "请输入用户名"),
    password: z.string().min(1, "请输入密码"),
    captchaToken: requireCaptcha ? z.string().min(1, "请先完成人机安全验证") : z.string(),
  });
}

function mapLoginErrorMessage(error: { status?: number; code?: string; message?: string }): string {
  if (error.status === 429) {
    return "登录尝试过于频繁，请稍后再试。";
  }

  switch (error.code) {
    case "INVALID_USERNAME_OR_PASSWORD":
    case "INVALID_EMAIL_OR_PASSWORD":
      return "用户名或密码错误，请核对后重试。";
    case "BANNED_USER":
      return "该用户已被停用，请联系系统管理员。";
    case "MISSING_RESPONSE":
    case "VERIFICATION_FAILED":
      return "人机验证未通过，请完成验证后重试。";
    default:
      return error.message || "登录失败，请稍后重试。";
  }
}

export const Route = createFileRoute("/_auth/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => {
    if (typeof search.redirect !== "string") {
      return {};
    }
    const safe = sanitizeRedirectTarget(search.redirect, "/");
    return safe === "/" ? {} : { redirect: safe };
  },
  beforeLoad: async ({ search }) => {
    const bootstrap = await adminAuth.getBootstrap();
    if (bootstrap) {
      throw redirect({ href: sanitizeRedirectTarget(search.redirect, "/") });
    }
  },
  loader: async () => {
    return adminAuth.getAuthConfig();
  },
  component: LoginPage,
});

function LoginPage() {
  const search = Route.useSearch();
  const authConfig = Route.useLoaderData();
  const router = useRouter();
  const queryClient = useQueryClient();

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
      try {
        const result = await authClient.signIn.username(
          {
            username: value.username.trim(),
            password: value.password,
          },
          value.captchaToken
            ? {
                headers: {
                  "x-captcha-response": value.captchaToken,
                },
              }
            : undefined,
        );

        if (result.error) {
          const message = mapLoginErrorMessage(result.error);
          setErrorMessage(message);
          if (turnstileSiteKey) {
            setCaptchaResetNonce((prev) => prev + 1);
          }
          return;
        }

        queryClient.clear();
        toast.success("登录成功");
        const target = sanitizeRedirectTarget(search.redirect, "/");
        await router.navigate({ href: target, replace: true });
      } catch {
        setErrorMessage("无法连接到认证服务，请确认后端服务运行正常。");
        if (turnstileSiteKey) {
          setCaptchaResetNonce((prev) => prev + 1);
        }
      }
    },
  });

  return (
    <>
      <AuthPageHeading description="请使用管理员分配的用户名和密码登录系统" title="管理后台登录" />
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
                {(field) => {
                  const invalid = isFieldInvalid(field.state.meta);
                  return (
                    <Field className="gap-1.5" data-invalid={invalid || undefined}>
                      <FieldLabel htmlFor="login-username">用户名</FieldLabel>
                      <Input
                        aria-invalid={invalid || undefined}
                        autoComplete="username"
                        className="h-10"
                        disabled={isSubmitting}
                        id="login-username"
                        name={field.name}
                        onBlur={field.handleBlur}
                        onChange={(event) => field.handleChange(event.target.value)}
                        placeholder="请输入用户名"
                        type="text"
                        value={field.state.value}
                      />
                      {invalid ? (
                        <FieldError
                          className="text-xs"
                          errors={toFieldErrors(field.state.meta.errors)}
                        />
                      ) : null}
                    </Field>
                  );
                }}
              </form.Field>

              <form.Field name="password">
                {(field) => {
                  const invalid = isFieldInvalid(field.state.meta);
                  return (
                    <Field className="gap-1.5" data-invalid={invalid || undefined}>
                      <div className="flex items-center justify-between">
                        <FieldLabel htmlFor="login-password">密码</FieldLabel>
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
                        <FieldError
                          className="text-xs"
                          errors={toFieldErrors(field.state.meta.errors)}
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
                          <FieldError
                            className="text-xs"
                            errors={toFieldErrors(field.state.meta.errors)}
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
