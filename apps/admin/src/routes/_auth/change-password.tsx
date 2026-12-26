import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { ChangePasswordPanel } from "../../components/account/change-password";
import { AuthPageHeading } from "../../components/auth/auth-page-heading";
import { useConfirmLeave } from "../../components/form/unsaved-changes";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { useApiAction } from "../../lib/api/api-action";
import { rejectFailedBootstrap } from "../../lib/auth/auth-bootstrap";
import { sanitizeRedirectTarget } from "../../lib/auth/redirect";

export const Route = createFileRoute("/_auth/change-password")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const target = sanitizeRedirectTarget(
      typeof search.redirect === "string" ? search.redirect : undefined,
      "/",
    );
    return target === "/" || target === "/change-password" ? {} : { redirect: target };
  },
  beforeLoad: ({ context, search }) => {
    rejectFailedBootstrap(context.bootstrap);
    if (context.bootstrap.status === "ok") throw redirect({ href: search.redirect ?? "/" });
    if (context.bootstrap.status === "mfa-setup-required")
      throw redirect({ to: "/mfa-setup", search });
    if (context.bootstrap.status !== "password-change-required")
      throw redirect({ to: "/login", search });
    return { impersonating: context.bootstrap.action === "stopImpersonation" };
  },
  head: ({ match }) => ({
    meta: [
      {
        title: getAdminDocumentTitle(
          match.context,
          match.context.impersonating ? "shell.stopImpersonation" : "auth.requiredPasswordTitle",
        ),
      },
    ],
  }),
  component: RequiredPasswordChange,
});

function RequiredPasswordChange() {
  const t = useTranslations("auth");
  const shell = useTranslations("shell");
  const router = useRouter();
  const queryClient = useQueryClient();
  const { redirect: target } = Route.useSearch();
  const { impersonating, publicSettings } = Route.useRouteContext();
  const exit = useApiAction();
  const confirmLeave = useConfirmLeave();
  const resume = async () => {
    queryClient.clear();
    // Re-read the restored Session before showing the requested page. The operator's own password may have expired.
    await router.navigate({ href: target ?? "/", replace: true });
  };

  const handleForcedSignOut = async () => {
    if (!(await confirmLeave())) return;
    await exit.run((api) => api.POST("/api/auth/sign-out"), {
      fallbackError: t("forcedSignOutFailed"),
      onSuccess: async () => {
        queryClient.clear();
        await router.navigate({
          to: "/login",
          search: {},
          replace: true,
          ignoreBlocker: true,
        });
      },
    });
  };

  return (
    <>
      {impersonating ? (
        <>
          <AuthPageHeading
            title={shell("stopImpersonation")}
            description={t("requiredStopImpersonation")}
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
            title={t("requiredPasswordTitle")}
            description={t("requiredPasswordDescription")}
          />
          <ChangePasswordPanel
            readOnly={false}
            passwordMinLength={publicSettings.passwordMinLength}
            onChanged={resume}
          />
        </>
      )}
      <Button
        variant="ghost"
        type="button"
        disabled={exit.pending}
        onClick={() => void handleForcedSignOut()}
      >
        {t("forcedSignOut")}
      </Button>
    </>
  );
}
