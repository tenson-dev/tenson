import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { AgentMcpConsole } from "../../../components/agent/mcp/mcp-console";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/agent/mcp")({
  beforeLoad: requirePermission(PERMISSIONS.AGENT_MCP_LIST),
  staticData: { breadcrumb: "agent.mcp.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.mcp.title") }],
  }),
  component: AgentMcpRoutePage,
});

function AgentMcpRoutePage() {
  const { session } = Route.useRouteContext();
  return <AgentMcpConsole impersonated={session.impersonatedBy !== null} />;
}
