import { createFileRoute, Outlet } from "@tanstack/react-router";

import { getAdminDocumentTitle } from "../../../i18n/document-title";

export const Route = createFileRoute("/_dashboard/agent")({
  staticData: { breadcrumb: "agent.moduleTitle" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.moduleTitle") }],
  }),
  component: AgentLayout,
});

function AgentLayout() {
  return <Outlet />;
}
