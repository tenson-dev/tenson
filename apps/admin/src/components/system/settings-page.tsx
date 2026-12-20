import { PERMISSIONS } from "@tenson/shared";
import {
  agentSettingsRegistry,
  type SettingsRegistry,
  systemSettings,
} from "@tenson/shared/settings";
import { Alert, AlertDescription, AlertTitle } from "@tenson/ui/components/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useHasPermission } from "../../lib/authz";
import { AgentScenesForm } from "../agent/agent-scenes-form";
import { useRegisterAgentPageContext } from "../agent/page-context";
import { SandboxSettingsForm } from "../agent/sandbox-settings";
import { QueryErrorAlert } from "../query-error-alert";
import { AdminPage } from "../server-data-table";
import { SettingsGroupForm } from "./settings-group-form";

export function settingsSearch(registry: SettingsRegistry) {
  return (search: Record<string, unknown>): { group?: string } =>
    typeof search.group === "string" &&
    (registry.getGroup(search.group) ||
      (registry === agentSettingsRegistry && ["scenes", "sandbox"].includes(search.group)))
      ? { group: search.group }
      : { group: undefined };
}

type SettingsPageProps = {
  activeGroup: string;
  onGroupChange: (next: string) => void;
} & ({ scope: "system"; impersonated?: never } | { scope: "agent"; impersonated: boolean });

export function SettingsPage({
  scope,
  activeGroup,
  onGroupChange,
  impersonated,
}: SettingsPageProps) {
  const t = useTranslations();
  const messages = useTranslations(`${scope}.settings`);
  const agent = scope === "agent";
  const sandbox = agent && activeGroup === "sandbox";
  const scenes = agent && activeGroup === "scenes";
  const registry = agent ? agentSettingsRegistry : systemSettings;
  const canUpdate = useHasPermission(
    agent ? PERMISSIONS.AGENT_SETTING_UPDATE : PERMISSIONS.SYSTEM_SETTING_UPDATE,
  );
  const query = $api.useQuery(
    "get",
    agent ? "/api/agents/settings" : "/api/settings",
    {},
    { enabled: !impersonated && !scenes && !sandbox },
  );
  useRegisterAgentPageContext({
    pageKey: `${scope}.settings`,
    title: messages("title"),
    filters: { group: activeGroup },
  });

  if (impersonated) {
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
  return (
    <AdminPage title={messages("title")} description={messages("description")}>
      <Tabs
        className="gap-5"
        value={activeGroup}
        onValueChange={(next) => {
          if (typeof next === "string") onGroupChange(next);
        }}
      >
        <TabsList aria-label={t("system.settings.groups")} className="border-b" variant="line">
          {agent ? (
            <TabsTrigger value="scenes">{t("agent.settings.scenes.title")}</TabsTrigger>
          ) : null}
          {agent && <TabsTrigger value="sandbox">{t("agent.sandbox.title")}</TabsTrigger>}
          {registry.groups.map((definition) => (
            <TabsTrigger key={definition.id} value={definition.id}>
              {t(definition.labelKey)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent key={activeGroup} value={activeGroup}>
          {sandbox ? (
            <SandboxSettingsForm canUpdate={canUpdate} />
          ) : scenes ? (
            <AgentScenesForm canUpdate={canUpdate} />
          ) : (
            <>
              {query.isError ? (
                <QueryErrorAlert
                  message={messages("loadFailed")}
                  onRetry={() => void query.refetch()}
                />
              ) : null}
              {query.isPending ? (
                <output className="block text-sm text-muted-foreground">
                  {messages("loading")}
                </output>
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
