import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { useTranslations } from "use-intl";

import { ChangePasswordPanel } from "../../components/account/change-password";
import { AuthPageHeading } from "../../components/auth-page-heading";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { useApiAction } from "../../lib/api-action";
import { sanitizeRedirectTarget } from "../../lib/redirect";

export const Route = createFileRoute("/_auth/change-password")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const target = sanitizeRedirectTarget(
      typeof search.redirect === "string" ? search.redirect : undefined,
      "/",
    );
    return target === "/" || target === "/change-password" ? {} : { redirect: target };
  },
  beforeLoad: ({ context, search }) => {
    if (context.bootstrap.status === "ok") throw redirect({ href: search.redirect ?? "/" });
    if (context.bootstrap.status !== "password-change-required")
      throw redirect({ to: "/login", search });
  },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "auth.requiredPasswordTitle") }],
  }),
  component: RequiredPasswordChange,
});

function RequiredPasswordChange() {
  const t = useTranslations("auth");
  const router = useRouter();
  const queryClient = useQueryClient();
  const { redirect: target } = Route.useSearch();
  const { publicSettings } = Route.useRouteContext();
  const signOut = useApiAction();

  return (
    <>
      <AuthPageHeading
        title={t("requiredPasswordTitle")}
        description={t("requiredPasswordDescription")}
      />
      <ChangePasswordPanel
        readOnly={false}
        passwordMinLength={publicSettings.passwordMinLength}
        onChanged={async () => {
          queryClient.clear();
          await router.navigate({ href: target ?? "/", replace: true });
        }}
      />
      <Button
        variant="ghost"
        type="button"
        disabled={signOut.pending}
        onClick={() =>
          void signOut.run((api) => api.POST("/api/auth/sign-out"), {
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
