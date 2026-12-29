import {
  Add01Icon,
  AiSparklesIcon,
  Cancel01Icon,
  ComponentIcon,
  GridViewIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PERMISSIONS } from "@tenson/shared";
import { DataTableRowActions } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@tenson/ui/components/input-group";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Switch } from "@tenson/ui/components/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useAuthz, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { Can } from "../../auth/can";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { rowActionIcons } from "../../table/row-action-icons";
import { AdminPage } from "../../table/server-data-table";
import { DefinitionHistory } from "./definition-history";
import { DefinitionSheet, type Definition } from "./definition-sheet";

const empty: Definition[] = [];
const statuses = ["all", "active", "disabled"] as const;

export function AgentDefinitionsConsole({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.definitions");
  const common = useTranslations("system.common");
  const skills = useTranslations("agent.skills");
  const canCreate = useHasPermission(PERMISSIONS.AGENT_DEFINITION_CREATE);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_DEFINITION_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_DEFINITION_DELETE);
  const list = $api.useQuery("get", "/api/agents/definitions", {}, { enabled: !impersonated });
  const options = $api.useQuery(
    "get",
    "/api/agents/definitions/options",
    {},
    { enabled: !impersonated },
  );
  const [historySlug, setHistorySlug] = useState<string | null>(null);
  const superAdmin = useAuthz()?.isSuperAdmin;
  const toggle = useApiAction();
  const [statusFilter, setStatusFilter] = useState<(typeof statuses)[number]>("all");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Definition | "create" | null>(null);
  const confirm = useConfirmAction<Definition>();
  if (impersonated) {
    return (
      <AdminPage title={t("title")}>
        <Alert>
          <AlertDescription>{t("blocked")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  }
  const items = list.data ?? empty;
  const history = items.find((item) => item.slug === historySlug);
  const effectiveStatus = (item: Definition) => (item.publishedVersion ? item.status : "disabled");
  const counts = Map.groupBy(items, effectiveStatus);
  const keyword = search.trim().toLowerCase();
  const visible = items.filter((item) => {
    if (statusFilter !== "all" && effectiveStatus(item) !== statusFilter) return false;
    if (!keyword) return true;
    return [item.name, item.slug, item.description].some((text) =>
      text.toLowerCase().includes(keyword),
    );
  });

  function definitionCard(item: Definition) {
    const rowLabel = `${item.name} (${item.slug})`;
    const settings = item.publishedVersion?.config ?? item.draft;
    const config = settings?.modelConfig;
    const model = config ? options.data?.models.find((m) => m.id === config.modelId) : undefined;
    const modelName = !config ? t("global") : model?.displayName || model?.name || "—";
    const roleIds = item.allowedRoleIds;
    const roleNames = options.data?.roles
      .filter((role) => roleIds.includes(role.id))
      .map((role) => role.name);
    const roleText = !roleIds.length
      ? t("all")
      : roleIds.length === 1 && roleNames?.length
        ? roleNames[0]
        : t("roleCount", { count: roleIds.length });
    const stats = !settings
      ? []
      : [
          {
            key: "tools",
            count: settings.tools.length,
            label: t("statTools", { count: settings.tools.length }),
          },
          {
            key: "bases",
            count: settings.knowledgeBaseIds.length,
            label: t("statKnowledgeBases", { count: settings.knowledgeBaseIds.length }),
          },
          {
            key: "skills",
            count: settings.skillIds.length + Number(settings.departmentAuditSkill),
            label: t("statSkills", {
              count: settings.skillIds.length + Number(settings.departmentAuditSkill),
            }),
          },
          {
            key: "mcp",
            count: settings.mcpServerIds.length,
            label: t("statMcp", { count: settings.mcpServerIds.length }),
          },
          {
            key: "delegates",
            count: settings.delegateAgentSlugs.length,
            label: t("statDelegates", { count: settings.delegateAgentSlugs.length }),
          },
        ].filter((entry) => entry.count > 0);
    const description = item.description.trim();

    return (
      <article
        key={item.slug}
        aria-label={item.name}
        data-disabled={effectiveStatus(item) !== "active" ? "" : undefined}
        className="group relative flex min-w-0 flex-col rounded-xl border bg-card text-card-foreground shadow-xs transition-[border-color,box-shadow,background-color] has-[>button]:hover:border-foreground/25 has-[>button]:hover:shadow-sm"
      >
        {canUpdate && (!item.isBuiltin || superAdmin) && options.data ? (
          <Button
            variant="link"
            aria-label={t("editNamed", { name: rowLabel })}
            title={item.name}
            className="absolute inset-0 size-full cursor-pointer rounded-xl"
            onClick={() => setEditing(item)}
          />
        ) : null}
        <div className="flex flex-1 flex-col gap-3 p-4 pb-3.5">
          <div className="flex items-start gap-3">
            <span
              className={`flex size-9 shrink-0 items-center justify-center rounded-xl transition-opacity group-data-disabled:opacity-55 ${
                item.isBuiltin ? "bg-primary/10 text-primary" : "bg-muted text-foreground/80"
              }`}
            >
              <HugeiconsIcon
                aria-hidden
                icon={item.isBuiltin ? AiSparklesIcon : ComponentIcon}
                className="size-4.5"
              />
            </span>
            <div className="min-w-0 flex-1 transition-opacity group-data-disabled:opacity-65">
              <div className="flex min-w-0 items-center gap-1.5">
                <h3
                  className="truncate text-sm leading-snug font-semibold tracking-[-0.01em]"
                  title={item.name}
                >
                  {item.name}
                </h3>
                {item.publishedVersion && (
                  <Badge variant="secondary">v{item.publishedVersion.versionNumber}</Badge>
                )}
                {item.draft && <Badge variant="outline">{t("draft")}</Badge>}
                {item.isBuiltin ? (
                  <Badge variant="outline" className="h-4.5 shrink-0 px-1.5 text-[11px]">
                    {t("builtin")}
                  </Badge>
                ) : null}
              </div>
              <code
                className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground"
                title={item.slug}
              >
                {item.slug}
              </code>
            </div>
            <div className="relative z-10 flex shrink-0 items-center">
              {canUpdate && !item.isBuiltin ? (
                <Switch
                  checked={effectiveStatus(item) === "active"}
                  disabled={toggle.pending || !item.publishedVersion}
                  aria-label={t(effectiveStatus(item) === "active" ? "disable" : "enable", {
                    name: rowLabel,
                  })}
                  onCheckedChange={(checked) => {
                    const { slug } = item;
                    void toggle.run(
                      (api) =>
                        api.PATCH("/api/agents/definitions/{slug}", {
                          params: { path: { slug } },
                          body: { status: checked ? "active" : "disabled" },
                        }),
                      {
                        fallbackError: t("saveFailed"),
                        successMessage: t("saved"),
                        invalidateKeys: INVALIDATE_SCOPES.agentDefinitions,
                      },
                    );
                  }}
                />
              ) : (
                <DictBadge variant={effectiveStatus(item) === "active" ? "success" : "secondary"}>
                  {skills(effectiveStatus(item) === "active" ? "statusActive" : "statusDisabled")}
                </DictBadge>
              )}
            </div>
          </div>

          <div className="transition-opacity group-data-disabled:opacity-65">
            {description ? (
              <p
                className="line-clamp-2 text-xs leading-relaxed text-muted-foreground"
                title={description}
              >
                {description}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground/60">{t("noDescription")}</p>
            )}
          </div>

          <div className="mt-auto flex flex-wrap items-center gap-1.5 transition-opacity group-data-disabled:opacity-65">
            {stats.length > 0 ? (
              stats.map((entry) => (
                <Badge
                  key={entry.key}
                  variant="secondary"
                  className="h-5 rounded-md px-1.5 text-[11px] font-normal tabular-nums"
                >
                  {entry.label}
                </Badge>
              ))
            ) : (
              <span className="text-xs text-muted-foreground/70">{t("noResources")}</span>
            )}
          </div>
        </div>

        <div className="flex min-h-11 items-center justify-between gap-2 rounded-b-[calc(var(--radius-xl)-1px)] border-t border-border/60 bg-muted/25 px-4 py-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground transition-opacity group-data-disabled:opacity-65">
            <span className="truncate font-medium text-foreground/80" title={modelName}>
              {modelName}
            </span>
            <span aria-hidden>·</span>
            <span className="shrink-0 truncate" title={roleNames?.join(", ")}>
              {roleText}
            </span>
          </div>
          <DataTableRowActions<Definition, Definition>
            row={item}
            rowLabel={rowLabel}
            className="relative z-10 shrink-0"
            maxInline={0}
            actions={[
              {
                id: "history",
                menuIcon: rowActionIcons.viewLogs,
                label: t("history"),
                hidden: !item.publishedVersion,
                onSelect: (item) => setHistorySlug(item.slug),
                inline: false,
              },
              {
                id: "delete",
                menuIcon: rowActionIcons.delete,
                label: common("delete"),
                destructive: true,
                hidden: !canDelete || item.isBuiltin,
                inline: false,
                onSelect: (target) => confirm.request(target),
              },
            ]}
          />
        </div>
      </article>
    );
  }

  return (
    <AdminPage
      title={t("title")}
      description={t("subtitle")}
      actions={
        <Can permission={PERMISSIONS.AGENT_DEFINITION_CREATE}>
          <Button size="sm" disabled={!options.data} onClick={() => setEditing("create")}>
            <HugeiconsIcon aria-hidden icon={Add01Icon} />
            {t("create")}
          </Button>
        </Can>
      }
    >
      {(list.isError || options.isError) && (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() => void Promise.all([list.refetch(), options.refetch()])}
        />
      )}
      <Tabs
        value={statusFilter}
        onValueChange={(value) => {
          const selected = statuses.find((item) => item === value);
          if (selected) setStatusFilter(selected);
        }}
        className="min-w-0 gap-4"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b pb-2">
          <div className="max-w-full min-w-0 overflow-x-auto">
            <TabsList variant="line" aria-label={common("status")} className="px-0">
              {statuses.map((key) => {
                const count = key === "all" ? items.length : (counts.get(key)?.length ?? 0);
                const label =
                  key === "all"
                    ? t("filterAll")
                    : skills(key === "active" ? "statusActive" : "statusDisabled");
                return (
                  <TabsTrigger key={key} value={key} className="gap-1.5 px-2">
                    {key === "all" ? (
                      <HugeiconsIcon aria-hidden icon={GridViewIcon} />
                    ) : (
                      <span
                        aria-hidden
                        className={`size-1.5 rounded-full ${
                          key === "active" ? "bg-emerald-500" : "bg-muted-foreground/45"
                        }`}
                      />
                    )}
                    {label}
                    <span className="min-w-5 rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums">
                      {count}
                    </span>
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </div>
          <InputGroup className="h-8 w-full sm:w-60">
            <InputGroupInput
              aria-label={t("search")}
              placeholder={t("search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <InputGroupAddon>
              <HugeiconsIcon aria-hidden icon={Search01Icon} />
            </InputGroupAddon>
            {search ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  aria-label={t("clearSearch")}
                  size="icon-xs"
                  onClick={() => setSearch("")}
                >
                  <HugeiconsIcon aria-hidden icon={Cancel01Icon} />
                </InputGroupButton>
              </InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
        <TabsContent key={statusFilter} value={statusFilter}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] gap-3.5">
            {list.isPending
              ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-[172px] rounded-xl" />)
              : null}
            {visible.map(definitionCard)}
            {list.data && !keyword && statusFilter === "all" && canCreate ? (
              <Button
                variant="outline"
                disabled={!options.data}
                className="h-full min-h-[172px] flex-col gap-2 rounded-xl border-dashed bg-muted/10 text-muted-foreground shadow-none hover:border-foreground/35 hover:bg-muted/30 hover:text-foreground"
                onClick={() => setEditing("create")}
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-muted">
                  <HugeiconsIcon aria-hidden icon={Add01Icon} className="size-5" />
                </span>
                {t("addCard")}
              </Button>
            ) : null}
            {list.data && !visible.length && (keyword || statusFilter !== "all" || !canCreate) ? (
              <div className="col-span-full flex min-h-40 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                {keyword || statusFilter !== "all" ? t("noResults") : t("empty")}
                {keyword || statusFilter !== "all" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSearch("");
                      setStatusFilter("all");
                    }}
                  >
                    {keyword && statusFilter === "all" ? t("clearSearch") : t("resetFilters")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </TabsContent>
      </Tabs>
      {history?.publishedVersion && (
        <DefinitionHistory
          item={history}
          canUpdate={canUpdate && (!history.isBuiltin || !!superAdmin)}
          onClose={() => setHistorySlug(null)}
          onRepair={(item) => {
            setHistorySlug(null);
            setEditing(item);
          }}
        />
      )}
      {editing && options.data && (
        <DefinitionSheet
          editing={editing === "create" ? null : editing}
          options={options.data}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmActionDialog
        controller={confirm}
        confirmText={common("deleteConfirm")}
        title={t("deleteTitle")}
        description={(item) => t("deleteDescription", { name: item.name })}
        onConfirm={(item, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/definitions/{slug}", {
                params: { path: { slug: item.slug } },
              }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted"),
              invalidateKeys: INVALIDATE_SCOPES.agentDefinitions,
            },
          )
        }
      />
    </AdminPage>
  );
}
