import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { systemSettings } from "@tenson/shared/settings";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useTranslations } from "use-intl";

import { useRegisterAgentPageContext } from "../../../components/agent/page-context";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { AdminPage } from "../../../components/server-data-table";
import { SettingsGroupForm } from "../../../components/system/settings-group-form";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { requirePermission, useHasPermission } from "../../../lib/authz";

export const Route = createFileRoute("/_dashboard/system/settings")({
  validateSearch: (search: Record<string, unknown>): { group?: string } =>
    typeof search.group === "string" && systemSettings.getGroup(search.group)
      ? { group: search.group }
      : {},
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_SETTING_READ),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.settings.title") }],
  }),
  component: SystemSettingsPage,
});

function SystemSettingsPage() {
  const t = useTranslations();
  const { group } = Route.useSearch();
  const activeGroup = group ?? systemSettings.groups[0].id;
  useRegisterAgentPageContext({
    pageKey: "system.settings",
    title: t("system.settings.title"),
    filters: { group: activeGroup },
  });
  const navigate = useNavigate({ from: Route.fullPath });
  const canUpdate = useHasPermission(PERMISSIONS.SYSTEM_SETTING_UPDATE);
  const query = $api.useQuery("get", "/api/settings");

  return (
    <AdminPage title={t("system.settings.title")} description={t("system.settings.description")}>
      {query.isError ? (
        <QueryErrorAlert
          message={t("system.settings.loadFailed")}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <output className="block text-sm text-muted-foreground">
          {t("system.settings.loading")}
        </output>
      ) : null}
      {query.data ? (
        <Tabs
          className="gap-5"
          value={activeGroup}
          onValueChange={(next) => {
            if (typeof next === "string") void navigate({ search: { group: next }, replace: true });
          }}
        >
          <TabsList aria-label={t("system.settings.groups")} className="border-b" variant="line">
            {systemSettings.groups.map((definition) => (
              <TabsTrigger key={definition.id} value={definition.id}>
                {t(definition.labelKey)}
              </TabsTrigger>
            ))}
          </TabsList>
          {query.data.groups.map((group) => {
            const definition = systemSettings.getGroup(group.id);
            return definition ? (
              <TabsContent key={group.id} value={group.id}>
                <SettingsGroupForm canUpdate={canUpdate} group={definition} items={group.items} />
              </TabsContent>
            ) : null;
          })}
        </Tabs>
      ) : null}
    </AdminPage>
  );
}
