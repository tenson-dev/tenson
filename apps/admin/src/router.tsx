import {
  createRouter as createTanStackRouter,
  type ErrorComponentProps,
  Link,
  useRouter,
} from "@tanstack/react-router";
import type { PublicSettings } from "@tenson/shared/settings";
import { Button, buttonVariants } from "@tenson/ui/components/button";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import { ApiHttpError } from "./lib/api/api-error";
import "./lib/runtime/dev-tools";
import { captureAdminException, initAdminSentry } from "./lib/runtime/sentry";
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
  const router = useRouter();
  const httpError = error instanceof ApiHttpError ? error : null;
  const forbidden = httpError?.statusCode === 403;
  useEffect(() => {
    if (!forbidden) reportRouterError(error, "router:errorComponent");
  }, [error, forbidden]);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-start justify-center gap-4 p-6">
      <div className="rounded-full bg-destructive/10 px-3 py-1 text-xs font-semibold text-destructive">
        {forbidden ? t("forbiddenBadge") : t("pageError")}
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">
        {forbidden ? t("forbiddenTitle") : t("pageErrorTitle")}
      </h1>
      <p className="text-sm text-muted-foreground">
        {forbidden ? t("forbiddenDescription") : t("pageErrorDescription")}
      </p>
      {httpError && !forbidden ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt>{t("httpStatus")}</dt>
          <dd>{httpError.statusCode}</dd>
          {httpError.requestId ? (
            <>
              <dt>{t("requestId")}</dt>
              <dd className="font-mono wrap-anywhere">{httpError.requestId}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      <div className="flex items-center gap-2">
        <Button
          onClick={() => void router.invalidate().then(reset)}
          size="sm"
          type="button"
          variant="outline"
        >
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
