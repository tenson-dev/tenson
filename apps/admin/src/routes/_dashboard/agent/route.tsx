import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { buttonVariants } from "@workspace/ui/components/button";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";

import { getAdminDocumentTitle } from "../../../i18n/document-title";

export const Route = createFileRoute("/_dashboard/agent")({
  staticData: { breadcrumb: "agent.moduleTitle" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.moduleTitle") }],
  }),
  component: AgentLayout,
});

export function AgentUnavailableView() {
  const t = useTranslations("agent.unavailable");
  const shell = useTranslations("shell");
  return (
    <section className="mx-auto flex min-h-[60vh] w-full flex-col items-start justify-center gap-4 py-6">
      <div className="rounded-full bg-muted px-3 py-1 text-xs font-semibold text-muted-foreground">
        {t("badge")}
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
      <p className="max-w-lg text-sm text-muted-foreground">{t("description")}</p>
      <Link className={buttonVariants({ size: "sm", variant: "outline" })} to="/">
        {shell("backToDashboard")}
      </Link>
    </section>
  );
}

export function AgentGate({ aiEnabled, children }: { aiEnabled: boolean; children: ReactNode }) {
  return aiEnabled ? <>{children}</> : <AgentUnavailableView />;
}

function AgentLayout() {
  const { authConfig } = Route.useRouteContext();
  return (
    <AgentGate aiEnabled={authConfig.aiEnabled === true}>
      <Outlet />
    </AgentGate>
  );
}
