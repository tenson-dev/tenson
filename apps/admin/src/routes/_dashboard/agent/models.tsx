import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { AgentModelsConsole } from "../../../components/agent/models/models-console";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/agent/models")({
  beforeLoad: requirePermission(PERMISSIONS.AGENT_MODEL_LIST),
  staticData: { breadcrumb: "agent.models.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.models.title") }],
  }),
  component: AgentModelsPage,
});

function AgentModelsPage() {
  const { session } = Route.useRouteContext();
  return <AgentModelsConsole impersonated={session.impersonatedBy !== null} />;
}
