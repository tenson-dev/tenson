import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";

import { AgentSkillsConsole } from "../../../components/agent/skills/skills-console";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/agent/skills")({
  beforeLoad: requirePermission(PERMISSIONS.AGENT_SKILL_LIST),
  staticData: { breadcrumb: "agent.skills.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.skills.title") }],
  }),
  component: AgentSkillsPage,
});

function AgentSkillsPage() {
  const { session } = Route.useRouteContext();
  return <AgentSkillsConsole impersonated={session.impersonatedBy !== null} />;
}
