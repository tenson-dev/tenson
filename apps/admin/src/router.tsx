import {
  createRouter as createTanStackRouter,
  type ErrorComponentProps,
  Link,
} from "@tanstack/react-router";
import type { PublicSettings } from "@workspace/shared/settings";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import { captureAdminException, initAdminSentry } from "./lib/sentry";
import { routeTree } from "./routeTree.gen";

export function reportRouterError(error: unknown, scope: string, extra?: Record<string, unknown>) {
  return captureAdminException(error, {
    scope,
    route: typeof window !== "undefined" ? window.location.pathname : undefined,
    extra,
    deduplicateObject: true,
  });
}

function AdminDefaultErrorComponent({ error, reset }: ErrorComponentProps) {
  const t = useTranslations("shell");
  useEffect(() => {
    reportRouterError(error, "router:errorComponent");
  }, [error]);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-start justify-center gap-4 p-6">
      <div className="rounded-full bg-destructive/10 px-3 py-1 text-xs font-semibold text-destructive">
        {t("pageError")}
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{t("pageErrorTitle")}</h1>
      <p className="text-sm text-muted-foreground">{t("pageErrorDescription")}</p>
      <div className="flex items-center gap-2">
        <Button onClick={() => reset()} size="sm" type="button" variant="outline">
          {t("retryPage")}
        </Button>
        <Link className={buttonVariants({ size: "sm" })} to="/">
          {t("backToDashboard")}
        </Link>
      </div>
    </main>
  );
}

export function getRouter() {
  // 在构建期判定是否启用上报，让未配置 DSN 的浏览器产物移除整个 SDK。
  if (typeof window !== "undefined" && import.meta.env.VITE_SENTRY_DSN) {
    initAdminSentry();
  }

  const router = createTanStackRouter({
    routeTree,
    context: {
      readCurrentPublicSettings: (): PublicSettings | undefined =>
        router.state.matches[0]?.context.publicSettings,
    },
    scrollRestoration: true,
    scrollToTopSelectors: ['[data-scroll-restoration-id="admin-content"]'],
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    defaultOnCatch: (error, errorInfo) => {
      reportRouterError(error, "router:onCatch", {
        componentStack: errorInfo?.componentStack,
      });
    },
    defaultErrorComponent: AdminDefaultErrorComponent,
  });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
