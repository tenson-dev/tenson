import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";

import { TurnstileWidget } from "../../components/turnstile-widget";
import { authClient } from "../../lib/auth-client";
import { sanitizeRedirectTarget } from "../../lib/redirect";
import { fetchAuthConfig, fetchCurrentSession } from "../../lib/session";

const BUILD_TIME_TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "").trim();

interface LoginSearch {
  redirect?: string;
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
    const session = await fetchCurrentSession();
    if (session) {
      throw redirect({ href: sanitizeRedirectTarget(search.redirect, "/") });
    }
  },
  loader: async () => {
    return fetchAuthConfig();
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

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaResetNonce, setCaptchaResetNonce] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage(null);

    const trimmedUsername = username.trim();
    if (!trimmedUsername || !password) {
      setErrorMessage("请输入用户名和密码。");
      return;
    }

    if (turnstileSiteKey && !captchaToken) {
      setErrorMessage("请先完成人机安全验证。");
      return;
    }

    setSubmitting(true);
    try {
      const result = await authClient.signIn.username(
        {
          username: trimmedUsername,
          password,
        },
        captchaToken
          ? {
              headers: {
                "x-captcha-response": captchaToken,
              },
            }
          : undefined,
      );

      if (result.error) {
        const message = mapLoginErrorMessage(result.error);
        setErrorMessage(message);
        if (turnstileSiteKey) {
          setCaptchaResetNonce((value) => value + 1);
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
        setCaptchaResetNonce((value) => value + 1);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="rounded-xl border bg-card p-6 shadow-xs">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor="login-username">
            用户名
          </label>
          <input
            autoComplete="username"
            className="flex h-10 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm ring-offset-background outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={submitting}
            id="login-username"
            name="username"
            onChange={(event) => setUsername(event.target.value)}
            placeholder="请输入用户名"
            required
            type="text"
            value={username}
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-medium" htmlFor="login-password">
            密码
          </label>
          <input
            autoComplete="current-password"
            className="flex h-10 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm ring-offset-background outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={submitting}
            id="login-password"
            name="password"
            onChange={(event) => setPassword(event.target.value)}
            placeholder="请输入密码"
            required
            type="password"
            value={password}
          />
        </div>

        {turnstileSiteKey ? (
          <TurnstileWidget
            onTokenChange={setCaptchaToken}
            resetNonce={captchaResetNonce}
            siteKey={turnstileSiteKey}
          />
        ) : null}

        {errorMessage ? (
          <div
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            {errorMessage}
          </div>
        ) : null}

        <Button className="w-full" disabled={submitting} type="submit">
          {submitting ? "正在登录..." : "登录"}
        </Button>

        <p className="text-center text-xs text-muted-foreground">
          本系统已关闭自助注册，如需开通用户权限请联系系统管理员。
        </p>
      </form>
    </section>
  );
}
