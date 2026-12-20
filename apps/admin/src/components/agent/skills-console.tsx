import {
  Add01Icon,
  Cancel01Icon,
  Download04Icon,
  GridViewIcon,
  RefreshIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PERMISSIONS } from "@tenson/shared";
import { DataTableRowActions } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription, AlertTitle } from "@tenson/ui/components/alert";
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

import { $api } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { useHasPermission } from "../../lib/authz";
import { useConfirmAction } from "../../lib/confirm-action";
import { triggerBrowserBlobDownload } from "../../lib/file-transfer";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { Can } from "../can";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import { rowActionIcons } from "../row-action-icons";
import { AdminPage } from "../server-data-table";
import { SkillFilesSheet } from "./skill-files-sheet";
import { SkillImportSheet } from "./skill-import-sheet";
import { useSkillSync, SkillSettingsSheet } from "./skill-settings-sheet";
import { SkillSummary, type Skill } from "./skill-summary";

const statuses = ["all", "active", "disabled"] as const;

export function AgentSkillsConsole({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.skills");
  const common = useTranslations("system.common");
  const controls = useTranslations("agent.definitions");
  const canCreate = useHasPermission(PERMISSIONS.AGENT_SKILL_CREATE);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_SKILL_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_SKILL_DELETE);
  const list = $api.useQuery("get", "/api/agents/skills", {}, { enabled: !impersonated });
  const runtime = $api.useQuery(
    "get",
    "/api/agents/skills/runtime",
    {},
    { enabled: !impersonated },
  );
  const sandboxEnabled = runtime.data?.sandboxEnabled;
  const options = $api.useQuery(
    "get",
    "/api/agents/skills/options",
    {},
    { enabled: !impersonated && canUpdate },
  );
  const sync = useSkillSync();
  const toggle = useApiAction();
  const download = useApiAction();
  function exportFiles({ slug }: Skill) {
    void download.run(
      (api) =>
        api.GET("/api/agents/skills/{slug}/export", {
          params: { path: { slug } },
          parseAs: "blob",
        }),
      {
        fallbackError: t("exportFailed"),
        onSuccess: (blob) => {
          if (blob) triggerBrowserBlobDownload(blob, slug + ".zip");
        },
      },
    );
  }
  const [statusFilter, setStatusFilter] = useState<(typeof statuses)[number]>("all");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Skill | "create" | null>(null);
  const [viewing, setViewing] = useState<Skill | null>(null);
  const confirm = useConfirmAction<Skill>();
  if (impersonated) {
    return (
      <AdminPage description={t("description")} title={t("title")}>
        <Alert>
          <AlertTitle>{t("impersonationBlockedTitle")}</AlertTitle>
          <AlertDescription>{t("impersonationBlockedDescription")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  }

  const items = list.data ?? [];
  const counts = Map.groupBy(items, (item) => item.status);
  const keyword = search.trim().toLowerCase();
  const visible = items.filter((item) => {
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    if (!keyword) return true;
    return [item.name, item.slug, item.description].some((text) =>
      text.toLowerCase().includes(keyword),
    );
  });

  const names = new Map(options.data?.agents.map((agent) => [agent.slug, agent.name]));
  function skillCard(item: Skill) {
    const active = item.status === "active";
    return (
      <article
        key={item.slug}
        aria-label={item.name}
        data-disabled={!active ? "" : undefined}
        className="group flex min-w-0 flex-col rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow hover:shadow-sm"
      >
        <SkillSummary
          sandboxEnabled={sandboxEnabled}
          item={item}
          action={
            canUpdate && !item.isBuiltin ? (
              <Switch
                checked={active}
                disabled={toggle.pending}
                aria-label={controls(active ? "disable" : "enable", { name: item.name })}
                onCheckedChange={(checked) =>
                  void toggle.run(
                    (api) =>
                      api.PATCH("/api/agents/skills/{slug}", {
                        params: { path: { slug: item.slug } },
                        body: { status: checked ? "active" : "disabled" },
                      }),
                    {
                      fallbackError: t("updateFailed"),
                      successMessage: t("updated", { name: item.name }),
                      invalidateKeys: INVALIDATE_SCOPES.agentSkills,
                    },
                  )
                }
              />
            ) : (
              <DictBadge variant={active ? "success" : "secondary"}>
                {t(active ? "statusActive" : "statusDisabled")}
              </DictBadge>
            )
          }
        />
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-b-xl border-t border-border/60 bg-muted/25 px-4 py-2">
          <div className="flex min-w-0 flex-wrap gap-1 text-xs text-muted-foreground transition-opacity group-data-disabled:opacity-65">
            {item.agentIds.length
              ? item.agentIds.map((slug) => (
                  <Badge key={slug} className="max-w-full" variant="outline">
                    <span className="truncate">{names.get(slug) ?? slug}</span>
                  </Badge>
                ))
              : t("noAgents")}
          </div>
          <DataTableRowActions<Skill, Skill>
            row={item}
            triggerLabel={controls("actions", { name: item.name })}
            maxInline={2}
            actions={[
              { id: "files", label: t("viewFiles"), onSelect: setViewing },
              {
                id: "edit",
                label: common("edit"),
                hidden: item.isBuiltin || !canUpdate,
                disabled: !options.data,
                onSelect: (target) => setEditing(target),
              },
              {
                id: "sync",
                label: t(sync.pending ? "syncing" : "sync"),
                hidden: item.isBuiltin || !canUpdate || !item.sourceRef,
                inline: false,
                menuIcon: <HugeiconsIcon aria-hidden icon={RefreshIcon} />,
                disabled: sync.pending,
                onSelect: (target) => sync.run(target),
              },
              {
                id: "export",
                label: t("exportZip"),
                inline: false,
                disabled: download.pending,
                menuIcon: <HugeiconsIcon aria-hidden icon={Download04Icon} />,
                onSelect: exportFiles,
              },
              {
                id: "delete",
                label: common("delete"),
                hidden: item.isBuiltin || !canDelete,
                inline: false,
                destructive: true,
                menuIcon: rowActionIcons.delete,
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
      description={t("description")}
      actions={
        <Can permission={PERMISSIONS.AGENT_SKILL_CREATE}>
          <Button size="sm" onClick={() => setEditing("create")}>
            <HugeiconsIcon aria-hidden icon={Add01Icon} />
            {t("create")}
          </Button>
        </Can>
      }
    >
      {(list.isError || runtime.isError || options.isError) && (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() =>
            void Promise.all([list.refetch(), runtime.refetch(), canUpdate && options.refetch()])
          }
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
                    ? controls("filterAll")
                    : t(key === "active" ? "statusActive" : "statusDisabled");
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
              aria-label={t("searchAria")}
              placeholder={t("searchPlaceholder")}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <InputGroupAddon>
              <HugeiconsIcon aria-hidden icon={Search01Icon} />
            </InputGroupAddon>
            {search ? (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  aria-label={controls("clearSearch")}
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
            {visible.map(skillCard)}
            {list.data && !keyword && statusFilter === "all" && canCreate ? (
              <Button
                variant="outline"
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
                {keyword || statusFilter !== "all" ? t("noResults") : t("emptyTitle")}
                {keyword || statusFilter !== "all" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSearch("");
                      setStatusFilter("all");
                    }}
                  >
                    {keyword && statusFilter === "all"
                      ? controls("clearSearch")
                      : controls("resetFilters")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </TabsContent>
      </Tabs>
      {viewing && (
        <SkillFilesSheet
          sandboxEnabled={sandboxEnabled}
          item={viewing}
          exporting={download.pending}
          onExport={() => exportFiles(viewing)}
          onClose={() => setViewing(null)}
        />
      )}
      {editing === "create" && (
        <SkillImportSheet
          sandboxEnabled={sandboxEnabled}
          options={options.data}
          canUpdate={canUpdate}
          onClose={() => setEditing(null)}
        />
      )}
      {editing && editing !== "create" && options.data && (
        <SkillSettingsSheet
          item={editing}
          options={options.data}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmActionDialog
        confirmText={common("deleteConfirm")}
        controller={confirm}
        description={(target) => t("deleteDescription", { name: target.name, slug: target.slug })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/skills/{slug}", {
                params: { path: { slug: target.slug } },
              }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted", { name: target.name }),
              invalidateKeys: INVALIDATE_SCOPES.agentSkills,
            },
          )
        }
        title={t("deleteTitle")}
      />
    </AdminPage>
  );
}
