import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { systemSettings } from "@tenson/shared/settings";

import { SettingsPage, settingsSearch } from "../../../components/system/settings-page";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/system/settings")({
  validateSearch: settingsSearch(systemSettings),
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_SETTING_READ),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.settings.title") }],
  }),
  component: SystemSettingsPage,
});

function SystemSettingsPage() {
  const { group } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <SettingsPage
      scope="system"
      activeGroup={group ?? systemSettings.groups[0].id}
      onGroupChange={(next) => void navigate({ search: { group: next }, replace: true })}
    />
  );
}
