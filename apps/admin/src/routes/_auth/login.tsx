import {
  AlertCircleIcon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Key01Icon,
  LockPasswordIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { validationMessage } from "@tenson/shared";
import { Button } from "@tenson/ui/components/button";
import { Input } from "@tenson/ui/components/input";
import { Label } from "@tenson/ui/components/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { toast } from "@tenson/ui/components/toast";
import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { AuthCaptcha, captchaRequired } from "../../components/auth/auth-captcha";
import { AuthPageHeading } from "../../components/auth/auth-page-heading";
import { formValidation, useAdminForm } from "../../components/form/admin-form";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { useApiAction } from "../../lib/api/api-action";
import { $api, apiFetchClient } from "../../lib/api/client";
import { adminAuth } from "../../lib/auth/auth-bootstrap";
import { sanitizeRedirectTarget } from "../../lib/auth/redirect";

type MfaMethod = ApiComponents["schemas"]["MfaMethod"];

interface LoginSearch {
  redirect?: string;
  ssoMfa?: boolean;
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

function AuthErrorAlert({ message }: { message: string }) {
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/8 px-3 py-2.5 text-sm text-destructive"
      role="alert"
    >
      <HugeiconsIcon
        aria-hidden
        className="mt-0.5 size-4 shrink-0"
        icon={AlertCircleIcon}
        strokeWidth={1.8}
      />
      {message}
    </div>
  );
}

export const Route = createFileRoute("/_auth/login")({
  validateSearch: (search: Record<string, unknown>): LoginSearch => {
    const redirect = sanitizeRedirectTarget(
      typeof search.redirect === "string" ? search.redirect : undefined,
      "/",
    );
    return {
      redirect: redirect === "/" ? undefined : redirect,
      ssoMfa: search.ssoMfa === true || undefined,
    };
  },
  beforeLoad: ({ context, search }) => {
    if (context.bootstrap.status === "ok") {
      redirect({ throw: true, href: sanitizeRedirectTarget(search.redirect, "/") });
    }
  },
  loader: async () => {
    return adminAuth.getAuthConfig();
  },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "auth.loginTitle") }],
  }),
  component: LoginPage,
});

function LoginPage() {
  const t = useTranslations("auth");
  const locale = useLocale();
  const search = Route.useSearch();
  const { captcha, mailConfigured } = Route.useLoaderData();
  const { publicSettings } = Route.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  // Sign-in issues a new Session and does not use mutation idempotency keys.
  const loginAction = useApiAction(apiFetchClient);
  const mfaAction = useApiAction(apiFetchClient);
  const ssoAction = useApiAction(apiFetchClient);
  const credentials = useTranslations("credentials");
  const providers = $api.useQuery("get", "/api/auth/sso/providers");
  const ssoChallenge = useQuery({
    ...$api.queryOptions("get", "/api/auth/mfa/challenge"),
    enabled: Boolean(search.ssoMfa),
  });

  const requireCaptcha = captchaRequired(captcha);
  const loginSchema = useMemo(() => createLoginSchema(requireCaptcha), [requireCaptcha]);

  const [captchaResetNonce, setCaptchaResetNonce] = useState(0);
  const [passwordMfaMethods, setMfaMethods] = useState<MfaMethod[] | null>(null);
  const mfaMethods = passwordMfaMethods ?? (search.ssoMfa ? ssoChallenge.data?.methods : null);
  const [selectedMfaMethod, setActiveMfaMethod] = useState<MfaMethod>("totp");
  const activeMfaMethod = mfaMethods?.includes(selectedMfaMethod)
    ? selectedMfaMethod
    : (mfaMethods?.[0] ?? "totp");
  const [mfaCode, setMfaCode] = useState("");
  const [lastError, setLastError] = useState<{ locale: typeof locale; message: string } | null>(
    null,
  );
  // The API localizes each sign-in response for its request. A response from the old Locale is
  // no longer relevant to the translated form.
  const errorMessage = lastError?.locale === locale ? lastError.message : null;

  const completeLogin = async () => {
    toast.success(t("signedIn"));
    queryClient.clear();
    const target = sanitizeRedirectTarget(search.redirect, "/");
    await router.navigate({ href: target, replace: true });
  };

  const form = useAdminForm({
    defaultValues: {
      username: "",
      password: "",
      captchaToken: "",
    },
    ...formValidation(loginSchema),
    onSubmit: async ({ value }) => {
      setLastError(null);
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
          fallbackError: t("signInFailed"),
          networkError: t("signInNetwork"),
          notifyError: (message) => {
            setLastError({ locale, message });
            if (requireCaptcha) {
              form.setFieldValue("captchaToken", "");
              setCaptchaResetNonce((prev) => prev + 1);
            }
          },
          onSuccess: async (data) => {
            if (data && "mfaRequired" in data && data.mfaRequired) {
              setMfaMethods(data.methods);
              setActiveMfaMethod(data.methods[0] ?? "totp");
              setMfaCode("");
              return;
            }
            await completeLogin();
          },
        },
      );
    },
  });

  const handleCodeVerify = async (method: "totp" | "recovery_code") => {
    setLastError(null);
    await mfaAction.run(
      (api) =>
        api.POST("/api/auth/mfa/verify", {
          body: { method, code: mfaCode.trim() },
        }),
      {
        fallbackError: t("mfaVerifyFailed"),
        networkError: t("signInNetwork"),
        notifyError: (message) => setLastError({ locale, message }),
        onSuccess: completeLogin,
      },
    );
  };

  const handlePasskeyVerify = async () => {
    setLastError(null);
    let options: Record<string, unknown> | undefined;
    const ok = await mfaAction.run((api) => api.POST("/api/auth/mfa/webauthn/options"), {
      fallbackError: t("mfaVerifyFailed"),
      networkError: t("signInNetwork"),
      notifyError: (message) => setLastError({ locale, message }),
      onSuccess: (data) => {
        options = data;
      },
    });
    if (!ok || !options) return;

    let assertion;
    try {
      assertion = await startAuthentication({
        optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
    } catch {
      setLastError({ locale, message: t("mfaPasskeyCancelled") });
      return;
    }

    await mfaAction.run(
      (api) =>
        api.POST("/api/auth/mfa/verify", {
          body: {
            method: "webauthn",
            response: assertion as unknown as Record<string, unknown>,
          },
        }),
      {
        fallbackError: t("mfaVerifyFailed"),
        networkError: t("signInNetwork"),
        notifyError: (message) => setLastError({ locale, message }),
        onSuccess: completeLogin,
      },
    );
  };

  const handleBackToPassword = () => {
    setMfaMethods(null);
    setMfaCode("");
    setLastError(null);
    void apiFetchClient.POST("/api/auth/sign-out").catch(() => undefined);
    if (search.ssoMfa)
      void router.navigate({ to: "/login", search: { redirect: search.redirect }, replace: true });
  };

  if (search.ssoMfa && ssoChallenge.isPending) {
    return (
      <div className="px-7 py-8 sm:px-8">
        <output className="text-sm text-muted-foreground">{credentials("loading")}</output>
      </div>
    );
  }

  if (mfaMethods) {
    return (
      <>
        <section className="space-y-6 px-7 pt-5 pb-6 sm:px-8 sm:pb-7">
          <AuthPageHeading
            description={t("mfaChallengeDescription")}
            title={t("mfaChallengeTitle")}
          />
          <Tabs
            onValueChange={(value) => {
              setActiveMfaMethod(value as MfaMethod);
              setMfaCode("");
              setLastError(null);
            }}
            value={activeMfaMethod}
          >
            <TabsList className="w-full">
              {mfaMethods.includes("totp") ? (
                <TabsTrigger className="flex-1" value="totp">
                  {t("mfaTabTotp")}
                </TabsTrigger>
              ) : null}
              {mfaMethods.includes("webauthn") ? (
                <TabsTrigger className="flex-1" value="webauthn">
                  {t("mfaTabPasskey")}
                </TabsTrigger>
              ) : null}
              {mfaMethods.includes("recovery_code") ? (
                <TabsTrigger className="flex-1" value="recovery_code">
                  {t("mfaTabRecovery")}
                </TabsTrigger>
              ) : null}
            </TabsList>

            {mfaMethods.includes("totp") ? (
              <TabsContent className="pt-4" value="totp">
                <form
                  className="space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleCodeVerify("totp");
                  }}
                >
                  <div className="space-y-2">
                    <Label htmlFor="mfa-totp-code">{t("mfaTotpCode")}</Label>
                    <Input
                      autoComplete="one-time-code"
                      className="h-10 font-mono tracking-[0.2em]"
                      disabled={mfaAction.pending}
                      id="mfa-totp-code"
                      inputMode="numeric"
                      maxLength={12}
                      onValueChange={setMfaCode}
                      placeholder={t("mfaTotpPlaceholder")}
                      required
                      value={mfaCode}
                    />
                  </div>
                  <Button
                    className="h-10 w-full"
                    disabled={mfaAction.pending || mfaCode.trim().length < 6}
                    type="submit"
                  >
                    {mfaAction.pending ? t("mfaVerifying") : t("mfaVerify")}
                  </Button>
                </form>
              </TabsContent>
            ) : null}

            {mfaMethods.includes("webauthn") ? (
              <TabsContent className="space-y-4 pt-4" value="webauthn">
                <p className="rounded-lg border border-border/80 bg-muted/40 px-3.5 py-3 text-sm leading-relaxed text-muted-foreground">
                  {t("mfaPasskeyHint")}
                </p>
                <Button
                  className="h-10 w-full"
                  disabled={mfaAction.pending}
                  onClick={() => void handlePasskeyVerify()}
                  type="button"
                >
                  <HugeiconsIcon
                    aria-hidden
                    className="size-4"
                    icon={Key01Icon}
                    strokeWidth={1.8}
                  />
                  {mfaAction.pending ? t("mfaVerifying") : t("mfaPasskeyButton")}
                </Button>
              </TabsContent>
            ) : null}

            {mfaMethods.includes("recovery_code") ? (
              <TabsContent className="pt-4" value="recovery_code">
                <form
                  className="space-y-4"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleCodeVerify("recovery_code");
                  }}
                >
                  <div className="space-y-2">
                    <Label htmlFor="mfa-recovery-code">{t("mfaRecoveryCode")}</Label>
                    <Input
                      autoComplete="off"
                      className="h-10 font-mono"
                      disabled={mfaAction.pending}
                      data-agent-secret
                      id="mfa-recovery-code"
                      maxLength={32}
                      onValueChange={setMfaCode}
                      placeholder={t("mfaRecoveryPlaceholder")}
                      required
                      value={mfaCode}
                    />
                  </div>
                  <Button
                    className="h-10 w-full"
                    disabled={mfaAction.pending || mfaCode.trim().length < 4}
                    type="submit"
                  >
                    {mfaAction.pending ? t("mfaVerifying") : t("mfaVerify")}
                  </Button>
                </form>
              </TabsContent>
            ) : null}
          </Tabs>

          {errorMessage ? <AuthErrorAlert message={errorMessage} /> : null}
        </section>

        <div className="border-t border-border/70 bg-muted/35 px-7 py-3 sm:px-8">
          <Button
            className="h-8 w-full text-xs text-muted-foreground hover:text-foreground"
            disabled={mfaAction.pending}
            onClick={handleBackToPassword}
            type="button"
            variant="ghost"
          >
            <HugeiconsIcon
              aria-hidden
              className="size-3.5"
              icon={ArrowLeft01Icon}
              strokeWidth={1.8}
            />
            {t("mfaBackToLogin")}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <section className="space-y-6 px-7 pt-5 pb-6 sm:px-8 sm:pb-7">
        <AuthPageHeading
          description={publicSettings.loginSubtitle || t("loginDescription")}
          title={t("loginTitle")}
        />
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(isSubmitting) => (
            <form.AppForm>
              <form.Form className="space-y-4" blocked={isSubmitting}>
                <form.AppField name="username">
                  {(field) => (
                    <field.Text
                      label={t("username")}
                      autoComplete="username"
                      className="h-10"
                      disabled={isSubmitting}
                      id="login-username"
                      placeholder={t("usernamePlaceholder")}
                      required
                      type="text"
                    />
                  )}
                </form.AppField>

                <form.AppField name="password">
                  {(field) => (
                    <field.Password
                      autoComplete="current-password"
                      disabled={isSubmitting}
                      id="login-password"
                      label={t("password")}
                      labelAction={
                        mailConfigured ? (
                          <Link
                            className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground hover:underline"
                            to="/forgot-password"
                          >
                            {t("forgotLink")}
                          </Link>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t("contactForReset")}
                          </span>
                        )
                      }
                      placeholder={t("passwordPlaceholder")}
                      required
                      size="lg"
                    />
                  )}
                </form.AppField>

                {requireCaptcha ? (
                  <form.AppField name="captchaToken">
                    {(field) => (
                      <field.Control group>
                        {() => (
                          <AuthCaptcha
                            onTokenChange={field.handleChange}
                            resetNonce={captchaResetNonce}
                            captcha={captcha}
                          />
                        )}
                      </field.Control>
                    )}
                  </form.AppField>
                ) : null}

                {errorMessage ? <AuthErrorAlert message={errorMessage} /> : null}

                <Button
                  className="group mt-1 h-10 w-full font-medium"
                  disabled={isSubmitting}
                  type="submit"
                >
                  <span>{isSubmitting ? t("signingIn") : t("signIn")}</span>
                  {!isSubmitting ? (
                    <HugeiconsIcon
                      aria-hidden
                      className="size-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5 motion-reduce:transition-none"
                      icon={ArrowRight01Icon}
                      strokeWidth={1.8}
                    />
                  ) : null}
                </Button>
              </form.Form>
            </form.AppForm>
          )}
        </form.Subscribe>

        {providers.data?.length ? (
          <div className="space-y-3 pt-1" aria-label={credentials("sso")}>
            <div className="relative flex items-center">
              <div className="flex-1 border-t border-border/80" />
              <span className="px-3 text-xs text-muted-foreground">{t("ssoDivider")}</span>
              <div className="flex-1 border-t border-border/80" />
            </div>
            <div className="space-y-2">
              {providers.data.map(({ id, name }) => (
                <Button
                  className="h-10 w-full"
                  key={id}
                  type="button"
                  variant="outline"
                  disabled={ssoAction.pending}
                  onClick={() =>
                    void ssoAction.run(
                      (api) =>
                        api.POST("/api/auth/sso/{provider}/start", {
                          params: { path: { provider: id } },
                        }),
                      {
                        fallbackError: credentials("changeFailed"),
                        onSuccess: (data) => {
                          if (data) window.location.assign(data.authorizationUrl);
                        },
                      },
                    )
                  }
                >
                  {credentials("signInWith", { name })}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      <div className="flex items-start gap-2 border-t border-border/70 bg-muted/35 px-7 py-3.5 text-xs leading-relaxed text-muted-foreground sm:px-8">
        <HugeiconsIcon
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/80"
          icon={LockPasswordIcon}
          strokeWidth={1.8}
        />
        <p>{t("registrationClosed")}</p>
      </div>
    </>
  );
}
