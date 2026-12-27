import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { systemSettings } from "@tenson/shared/settings";

import { SettingsPage, settingsSearch } from "../../../components/system/settings-page";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";

export const Route = createFileRoute("/_dashboard/system/settings")({
  validateSearch: settingsSearch(systemSettings),
  beforeLoad: requirePermission(
    [PERMISSIONS.SYSTEM_SETTING_READ, PERMISSIONS.SYSTEM_CONFIG_LIST],
    "ANY",
  ),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.settings.title") }],
  }),
  component: SystemSettingsPage,
});

function SystemSettingsPage() {
  const { session } = Route.useRouteContext();
  const { group } = Route.useSearch();
  const navigate = Route.useNavigate();
  const canReadSettings = useHasPermission(PERMISSIONS.SYSTEM_SETTING_READ);
  const canListConfigs = useHasPermission(PERMISSIONS.SYSTEM_CONFIG_LIST);
  const fallbackGroup = canReadSettings ? systemSettings.groups[0].id : "configs";
  const activeGroup =
    group === "configs"
      ? canListConfigs
        ? "configs"
        : fallbackGroup
      : canReadSettings
        ? (group ?? fallbackGroup)
        : "configs";

  return (
    <SettingsPage
      scope="system"
      impersonated={Boolean(session?.impersonatedBy)}
      activeGroup={activeGroup}
      onGroupChange={(next) => void navigate({ search: { group: next }, replace: true })}
    />
  );
}
