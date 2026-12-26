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

export function settingsSearch(registry: SettingsRegistry) {
  return (search: Record<string, unknown>): { group?: string } =>
    typeof search.group === "string" &&
    (registry.getGroup(search.group) ||
      (registry === agentSettingsRegistry &&
        ["scenes", "sandbox", "observability"].includes(search.group)))
      ? { group: search.group }
      : { group: undefined };
}

function KnowledgeRuntimeStatus() {
  const t = useTranslations("agent.settings.knowledgeRuntime");
  const query = $api.useQuery("get", "/api/agents/settings/knowledge-runtime");
  if (query.isError) {
    return <QueryErrorAlert message={t("loadFailed")} onRetry={() => void query.refetch()} />;
  }
  if (!query.data) return null;
  const { ftsEngine, ftsConfig, parserConfigured, parserMode } = query.data;
  return (
    <dl
      aria-label={t("title")}
      className="mb-4 flex max-w-3xl flex-wrap gap-x-6 gap-y-2 rounded-xl border bg-muted/30 px-5 py-3 text-sm sm:px-6"
    >
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">{t("engine")}</dt>
        <dd className="font-medium wrap-anywhere">
          {ftsEngine}
          {ftsEngine === "regconfig" && ftsConfig ? ` (${ftsConfig})` : null}
        </dd>
      </div>
      <div className="flex flex-wrap gap-x-2">
        <dt className="text-muted-foreground">{t("parser")}</dt>
        <dd className="font-medium">
          {t(parserConfigured ? "configured" : "unconfigured")} · {t(parserMode)}
        </dd>
      </div>
    </dl>
  );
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
  const isMobile = useIsMobile();
  const agent = scope === "agent";
  const sandbox = agent && activeGroup === "sandbox";
  const scenes = agent && activeGroup === "scenes";
  const observability = agent && activeGroup === "observability";
  const registry = agent ? agentSettingsRegistry : systemSettings;
  const canUpdate = useHasPermission(
    agent ? PERMISSIONS.AGENT_SETTING_UPDATE : PERMISSIONS.SYSTEM_SETTING_UPDATE,
  );
  const query = $api.useQuery(
    "get",
    agent ? "/api/agents/settings" : "/api/settings",
    {},
    { enabled: !impersonated && !scenes && !sandbox && !observability },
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
          {agent && (
            <TabsTrigger className={triggerClassName} value="sandbox">
              {t("agent.sandbox.title")}
            </TabsTrigger>
          )}
          {agent && (
            <TabsTrigger className={triggerClassName} value="observability">
              {t("agent.observability.title")}
            </TabsTrigger>
          )}
          {registry.groups.map((definition) => (
            <TabsTrigger className={triggerClassName} key={definition.id} value={definition.id}>
              {t(definition.labelKey)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent className="w-full min-w-0" key={activeGroup} value={activeGroup}>
          {sandbox ? (
            <SandboxSettingsForm canUpdate={canUpdate} />
          ) : scenes ? (
            <AgentScenesForm canUpdate={canUpdate} />
          ) : observability ? (
            <ObservabilitySettingsForm canUpdate={canUpdate} />
          ) : (
            <>
              {agent && activeGroup === "knowledge" && <KnowledgeRuntimeStatus />}
              {query.isError ? (
                <QueryErrorAlert
                  message={messages("loadFailed")}
                  onRetry={() => void query.refetch()}
                />
              ) : null}
              {query.isPending ? (
                <SettingsPanelSkeleton
                  label={messages("loading")}
                  rows={group?.settings.length ?? 3}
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
