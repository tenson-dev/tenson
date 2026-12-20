import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { agentSettingsRegistry } from "@tenson/shared/settings";

import { SettingsPage, settingsSearch } from "../../../components/system/settings-page";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/authz";

export const Route = createFileRoute("/_dashboard/agent/settings")({
  validateSearch: settingsSearch(agentSettingsRegistry),
  beforeLoad: requirePermission(PERMISSIONS.AGENT_SETTING_READ),
  staticData: { breadcrumb: "agent.settings.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.settings.title") }],
  }),
  component: AgentSettingsPage,
});

function AgentSettingsPage() {
  const { session } = Route.useRouteContext();
  const { group } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <SettingsPage
      scope="agent"
      impersonated={session.impersonatedBy !== null}
      activeGroup={group ?? agentSettingsRegistry.groups[0].id}
      onGroupChange={(next) => void navigate({ search: { group: next }, replace: true })}
    />
  );
}
