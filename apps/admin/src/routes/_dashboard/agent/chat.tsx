import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@workspace/shared";

import { AgentWorkspace } from "../../../components/agent/workspace";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/authz";

export const Route = createFileRoute("/_dashboard/agent/chat")({
  beforeLoad: requirePermission(PERMISSIONS.AGENT_CHAT),
  staticData: { breadcrumb: "agent.workspace.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.workspace.title") }],
  }),
  component: AgentChatPage,
});

function AgentChatPage() {
  const { session } = Route.useRouteContext();
  return <AgentWorkspace impersonated={session.impersonatedBy !== null} />;
}
