import { PERMISSIONS } from "@tenson/shared";
import {
  agentSettingsRegistry,
  type SettingsRegistry,
  systemSettings,
} from "@tenson/shared/settings";
import { Alert, AlertDescription, AlertTitle } from "@tenson/ui/components/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useIsMobile } from "@tenson/ui/hooks/use-mobile";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { useHasPermission } from "../../lib/auth/authz";
import { useRegisterAgentPageContext } from "../agent/chat/page-context";
import { AgentScenesForm } from "../agent/models/agent-scenes-form";
import { SandboxSettingsForm } from "../agent/sandbox/sandbox-settings";
import { ObservabilitySettingsForm } from "../agent/settings/observability-settings";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { AdminPage } from "../table/server-data-table";
import { SettingsGroupForm } from "./settings-group-form";
import { SettingsPanelSkeleton } from "./settings-panel-skeleton";
import { SystemConfigsPanel } from "./system-configs-panel";

const AGENT_SPECIAL_GROUPS = new Set(["scenes", "integrations"]);
const AGENT_HIDDEN_GROUPS = new Set(["metering"]);
const SYSTEM_SPECIAL_GROUPS = new Set(["configs"]);

export function settingsSearch(registry: SettingsRegistry) {
  return (search: Record<string, unknown>): { group?: string } => {
    if (typeof search.group !== "string") return { group: undefined };
    if (registry === agentSettingsRegistry) {
      if (search.group === "sandbox" || search.group === "observability") {
        return { group: "integrations" };
      }
      if (AGENT_SPECIAL_GROUPS.has(search.group)) {
        return { group: search.group };
      }
      if (!AGENT_HIDDEN_GROUPS.has(search.group) && registry.getGroup(search.group)) {
        return { group: search.group };
      }
      return { group: undefined };
    }
    if (SYSTEM_SPECIAL_GROUPS.has(search.group)) {
      return { group: search.group };
    }
    return registry.getGroup(search.group) ? { group: search.group } : { group: undefined };
  };
}

type SettingsPageProps = {
  activeGroup: string;
  onGroupChange: (next: string) => void;
} & ({ scope: "system"; impersonated?: boolean } | { scope: "agent"; impersonated: boolean });

export function SettingsPage({
  scope,
  activeGroup,
  onGroupChange,
  impersonated,
}: SettingsPageProps) {
  const t = useTranslations();
  const messages = useTranslations(`${scope}.settings`);
  const isMobile = useIsMobile();
  const agent = scope === "agent";
  const canReadSystemSettings = useHasPermission(PERMISSIONS.SYSTEM_SETTING_READ);
  const canListConfigs = useHasPermission(PERMISSIONS.SYSTEM_CONFIG_LIST);
  const scenes = agent && activeGroup === "scenes";
  const integrations = agent && activeGroup === "integrations";
  const configs = !agent && activeGroup === "configs" && canListConfigs;
  const registry = agent ? agentSettingsRegistry : systemSettings;
  const visibleGroups = agent
    ? registry.groups.filter((definition) => !AGENT_HIDDEN_GROUPS.has(definition.id))
    : canReadSystemSettings
      ? registry.groups
      : [];
  const canUpdate = useHasPermission(
    agent ? PERMISSIONS.AGENT_SETTING_UPDATE : PERMISSIONS.SYSTEM_SETTING_UPDATE,
  );
  const query = $api.useQuery(
    "get",
    agent ? "/api/agents/settings" : "/api/settings",
    {},
    {
      enabled: agent
        ? !impersonated && !scenes && !integrations
        : !configs && canReadSystemSettings,
    },
  );
  useRegisterAgentPageContext({
    pageKey: `${scope}.settings`,
    title: messages("title"),
    filters: { group: activeGroup },
  });

  if (agent && impersonated) {
    return (
      <AdminPage title={messages("title")} description={messages("description")}>
        <Alert>
          <AlertTitle>{t("agent.settings.impersonationBlockedTitle")}</AlertTitle>
          <AlertDescription>{t("agent.settings.impersonationBlockedDescription")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  }

  const group = registry.getGroup(activeGroup);
  const current = query.data?.groups.find(({ id }) => id === activeGroup);
  const triggerClassName =
    "flex-none group-data-vertical/tabs:h-auto group-data-vertical/tabs:rounded-none group-data-vertical/tabs:px-3 group-data-vertical/tabs:py-2 group-data-vertical/tabs:pe-4";
  return (
    <AdminPage title={messages("title")} description={messages("description")}>
      <Tabs
        className="data-horizontal:gap-5 data-vertical:items-start data-vertical:gap-8"
        orientation={isMobile ? "horizontal" : "vertical"}
        value={activeGroup}
        onValueChange={(next) => {
          if (typeof next === "string") onGroupChange(next);
        }}
      >
        <TabsList
          aria-label={t("system.settings.groups")}
          className="group-data-horizontal/tabs:w-full group-data-horizontal/tabs:max-w-full group-data-horizontal/tabs:justify-start group-data-horizontal/tabs:overflow-x-auto group-data-horizontal/tabs:border-b group-data-vertical/tabs:sticky group-data-vertical/tabs:top-6 group-data-vertical/tabs:w-56 group-data-vertical/tabs:shrink-0 group-data-vertical/tabs:items-stretch group-data-vertical/tabs:border-r group-data-vertical/tabs:p-0"
          variant="line"
        >
          {agent ? (
            <TabsTrigger className={triggerClassName} value="scenes">
              {t("agent.settings.scenes.title")}
            </TabsTrigger>
          ) : null}
          {visibleGroups.map((definition) => (
            <TabsTrigger className={triggerClassName} key={definition.id} value={definition.id}>
              {t(definition.labelKey)}
            </TabsTrigger>
          ))}
          {agent ? (
            <TabsTrigger className={triggerClassName} value="integrations">
              {t("agent.settings.integrations")}
            </TabsTrigger>
          ) : canListConfigs ? (
            <TabsTrigger className={triggerClassName} value="configs">
              {t("system.configs.extendedTab")}
            </TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent className="w-full min-w-0" key={activeGroup} value={activeGroup}>
          {scenes ? (
            <AgentScenesForm canUpdate={canUpdate} />
          ) : integrations ? (
            <div className="space-y-6">
              <SandboxSettingsForm canUpdate={canUpdate} />
              <ObservabilitySettingsForm canUpdate={canUpdate} />
            </div>
          ) : configs ? (
            <SystemConfigsPanel impersonated={Boolean(impersonated)} />
          ) : (
            <>
              {query.isError ? (
                <QueryErrorAlert
                  message={messages("loadFailed")}
                  onRetry={() => void query.refetch()}
                />
              ) : null}
              {query.isPending ? (
                <SettingsPanelSkeleton
                  label={messages("loading")}
                  rows={group?.settings.length ?? 2}
                />
              ) : null}
              {group && current ? (
                <SettingsGroupForm
                  scope={scope}
                  canUpdate={canUpdate}
                  group={group}
                  items={current.items}
                />
              ) : null}
            </>
          )}
        </TabsContent>
      </Tabs>
    </AdminPage>
  );
}
