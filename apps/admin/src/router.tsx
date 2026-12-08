import {
  createRouter as createTanStackRouter,
  type ErrorComponentProps,
  Link,
} from "@tanstack/react-router";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { useEffect } from "react";

import { captureAdminException, initAdminSentry } from "./lib/sentry";
import { routeTree } from "./routeTree.gen";

const reportedRouterErrors = new WeakSet<object>();

function reportRouterError(error: unknown, scope: string, extra?: Record<string, unknown>) {
  if (error && typeof error === "object") {
    if (reportedRouterErrors.has(error)) {
      return;
    }
    reportedRouterErrors.add(error);
  }
  captureAdminException(error, {
    scope,
    route: typeof window !== "undefined" ? window.location.pathname : undefined,
    extra,
  });
}

function AdminDefaultErrorComponent({ error, reset }: ErrorComponentProps) {
  useEffect(() => {
    reportRouterError(error, "router:errorComponent");
  }, [error]);

  return (
    <main className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-start justify-center gap-4 p-6">
      <div className="rounded-full bg-destructive/10 px-3 py-1 text-xs font-semibold text-destructive">
        页面异常
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">页面加载或渲染异常</h1>
      <p className="text-sm text-muted-foreground">
        系统已记录异常上下文，请尝试重新加载当前页面或返回工作台。
      </p>
      <div className="flex items-center gap-2">
        <Button onClick={() => reset()} size="sm" type="button" variant="outline">
          重试当前页面
        </Button>
        <Link className={buttonVariants({ size: "sm" })} to="/">
          返回工作台
        </Link>
      </div>
    </main>
  );
}

export function getRouter() {
  if (typeof window !== "undefined") {
    initAdminSentry();
  }

  return createTanStackRouter({
    routeTree,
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
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
