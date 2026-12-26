import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { MfaSecurityPanel } from "../../components/account/mfa-security-panel";
import { AuthPageHeading } from "../../components/auth/auth-page-heading";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { useApiAction } from "../../lib/api/api-action";
import { sanitizeRedirectTarget } from "../../lib/auth/redirect";

export const Route = createFileRoute("/_auth/mfa-setup")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const target = sanitizeRedirectTarget(
      typeof search.redirect === "string" ? search.redirect : undefined,
      "/",
    );
    return target === "/" || target === "/mfa-setup" ? {} : { redirect: target };
  },
  beforeLoad: ({ context, search }) => {
    if (context.bootstrap.status === "ok") throw redirect({ href: search.redirect ?? "/" });
    if (context.bootstrap.status === "password-change-required") {
      throw redirect({ to: "/change-password", search });
    }
    if (context.bootstrap.status !== "mfa-setup-required") {
      throw redirect({ to: "/login", search });
    }
    return { impersonating: context.bootstrap.action === "stopImpersonation" };
  },
  head: ({ match }) => ({
    meta: [
      {
        title: getAdminDocumentTitle(
          match.context,
          match.context.impersonating ? "shell.stopImpersonation" : "auth.requiredMfaTitle",
        ),
      },
    ],
  }),
  component: RequiredMfaSetup,
});

function RequiredMfaSetup() {
  const t = useTranslations("auth");
  const shell = useTranslations("shell");
  const router = useRouter();
  const queryClient = useQueryClient();
  const { redirect: target } = Route.useSearch();
  const { impersonating } = Route.useRouteContext();
  const exit = useApiAction();

  const resume = async () => {
    queryClient.clear();
    await router.navigate({ href: target ?? "/", replace: true });
  };

  return (
    <>
      {impersonating ? (
        <>
          <AuthPageHeading
            title={shell("stopImpersonation")}
            description={t("requiredMfaStopImpersonation")}
          />
          <Button
            className="w-full"
            type="button"
            disabled={exit.pending}
            onClick={() =>
              void exit.run((api) => api.POST("/api/sessions/stop-impersonating"), {
                fallbackError: shell("stopImpersonationFailed"),
                successMessage: shell("stoppedImpersonation"),
                onSuccess: resume,
              })
            }
          >
            {shell("stopImpersonation")}
          </Button>
        </>
      ) : (
        <>
          <AuthPageHeading
            title={t("requiredMfaTitle")}
            description={t("requiredMfaDescription")}
          />
          <MfaSecurityPanel readOnly={false} onEnrolled={resume} />
        </>
      )}
      <Button
        variant="ghost"
        type="button"
        disabled={exit.pending}
        onClick={() =>
          void exit.run((api) => api.POST("/api/auth/sign-out"), {
            fallbackError: t("forcedSignOutFailed"),
            onSuccess: async () => {
              queryClient.clear();
              await router.navigate({ to: "/login", search: {}, replace: true });
            },
          })
        }
      >
        {t("forcedSignOut")}
      </Button>
    </>
  );
}
