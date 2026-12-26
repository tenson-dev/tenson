import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { AgentDefinitionsConsole } from "../../../components/agent/definitions/definitions-console";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/agent/definitions")({
  beforeLoad: requirePermission(PERMISSIONS.AGENT_DEFINITION_LIST),
  staticData: { breadcrumb: "agent.definitions.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.definitions.title") }],
  }),
  component: AgentDefinitionsPage,
});

function AgentDefinitionsPage() {
  const { session } = Route.useRouteContext();
  return <AgentDefinitionsConsole impersonated={session.impersonatedBy !== null} />;
}
