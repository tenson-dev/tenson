import {
  Add01Icon,
  Cancel01Icon,
  ComponentIcon,
  Download04Icon,
  GridViewIcon,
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
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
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
import { McpServerSheet, type AgentMcpServerItem } from "./mcp-server-sheet";

const statuses = ["all", "active", "disabled"] as const;

export function AgentMcpConsole({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.mcp");
  const common = useTranslations("system.common");
  const controls = useTranslations("agent.definitions");
  const canCreate = useHasPermission(PERMISSIONS.AGENT_MCP_CREATE);
  const canUpdate = useHasPermission(PERMISSIONS.AGENT_MCP_UPDATE);
  const skills = useTranslations("agent.skills");
  const canTest = useHasPermission(PERMISSIONS.AGENT_MCP_TEST);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_MCP_DELETE);
  const list = $api.useQuery("get", "/api/agents/mcp-servers", {}, { enabled: !impersonated });
  const options = $api.useQuery(
    "get",
    "/api/agents/mcp-servers/options",
    {},
    { enabled: !impersonated && (canCreate || canUpdate) },
  );
  const toggle = useApiAction();
  const download = useApiAction();

  function exportManifest() {
    void download.run((api) => api.GET("/api/agents/mcp-servers/export", { parseAs: "blob" }), {
      fallbackError: t("json.exportFailed"),
      onSuccess: (blob) => {
        if (blob) triggerBrowserBlobDownload(blob, "mcp-servers.json");
      },
    });
  }
  const [transport, setTransport] = useState<"all" | AgentMcpServerItem["transport"]>("all");
  const [statusFilter, setStatusFilter] = useState<(typeof statuses)[number]>("all");
  const [search, setSearch] = useState("");
  const [sheet, setSheet] = useState<{ server?: AgentMcpServerItem; step: 1 | 2 } | null>(null);
  const confirm = useConfirmAction<AgentMcpServerItem>();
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
  const filtered = !!keyword || statusFilter !== "all" || transport !== "all";
  const visible = items.filter((item) => {
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    if (transport !== "all" && transport !== item.transport) return false;
    if (!keyword) return true;
    return [item.name, item.slug, item.url, item.description].some((text) =>
      text?.toLowerCase().includes(keyword),
    );
  });

  const names = new Map(options.data?.agents.map((agent) => [agent.slug, agent.name]));
  function serverCard(item: AgentMcpServerItem) {
    const active = item.status === "active";
    return (
      <article
        key={item.slug}
        aria-label={item.name}
        data-disabled={!active ? "" : undefined}
        className="group flex min-w-0 flex-col rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow hover:shadow-sm"
      >
        <div className="flex flex-1 flex-col gap-3 p-4">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary group-data-disabled:opacity-60">
              <HugeiconsIcon aria-hidden icon={ComponentIcon} className="size-5" />
            </span>
            <div className="min-w-0 flex-1 group-data-disabled:opacity-65">
              <h3 title={item.name} className="truncate text-sm font-semibold">
                {item.name}
              </h3>
              <code className="block truncate text-xs text-muted-foreground">{item.slug}</code>
            </div>
            {canUpdate ? (
              <Switch
                checked={active}
                disabled={toggle.pending}
                aria-label={controls(active ? "disable" : "enable", { name: item.name })}
                onCheckedChange={(checked) =>
                  void toggle.run(
                    (api) =>
                      api.PATCH("/api/agents/mcp-servers/{slug}/status", {
                        params: { path: { slug: item.slug } },
                        body: { status: checked ? "active" : "disabled" },
                      }),
                    {
                      fallbackError: t("updateFailed"),
                      successMessage: t("updated", { name: item.name }),
                      invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
                    },
                  )
                }
              />
            ) : (
              <DictBadge variant={active ? "success" : "secondary"}>
                {t(active ? "statusActive" : "statusDisabled")}
              </DictBadge>
            )}
          </div>
          {item.description && (
            <p className="line-clamp-2 text-xs leading-relaxed wrap-anywhere text-muted-foreground group-data-disabled:opacity-65">
              {item.description}
            </p>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-1.5 group-data-disabled:opacity-65">
            <Badge variant="outline">
              {t(item.transport === "http" ? "transportHttp" : "transportSse")}
            </Badge>
            {item.authMode === "oauth2" ? (
              <Badge variant="secondary">{t("oauth")}</Badge>
            ) : item.authMode === "none" ? (
              <Badge variant="secondary">{t("authHeadersNone")}</Badge>
            ) : (
              item.authHeaderNames.map((name) => (
                <Badge variant="secondary" className="max-w-full" key={name}>
                  <span className="truncate">{name}</span>
                </Badge>
              ))
            )}
            <DictBadge
              variant={
                item.lastTestError ? "destructive" : item.lastTestedAt ? "success" : "secondary"
              }
            >
              {t(
                item.lastTestError
                  ? "testFailedBadge"
                  : item.lastTestedAt
                    ? "testPassed"
                    : "neverTested",
              )}
            </DictBadge>
          </div>
          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground group-data-disabled:opacity-65">
            {item.agentIds.length
              ? item.agentIds.map((slug) => (
                  <Badge key={slug} variant="outline" className="max-w-full">
                    <span className="truncate">{names.get(slug) ?? slug}</span>
                  </Badge>
                ))
              : skills("noAgents")}
          </div>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-b-xl border-t border-border/60 bg-muted/25 px-4 py-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!canUpdate && !canTest}
            onClick={() => setSheet({ server: item, step: 2 })}
            className="h-7 rounded-full text-xs tabular-nums"
          >
            {t("toolsCount", {
              enabled: item.toolPolicy.filter((tool) => tool.enabled).length,
              total: item.toolPolicy.length,
            })}
          </Button>
          <DataTableRowActions<AgentMcpServerItem, AgentMcpServerItem>
            row={item}
            triggerLabel={controls("actions", { name: item.name })}
            maxInline={1}
            actions={[
              {
                id: "edit",
                label: common("edit"),
                hidden: !canUpdate,
                disabled: !options.data,
                onSelect: (target) => setSheet({ server: target, step: 1 }),
              },
              {
                id: "delete",
                label: common("delete"),
                hidden: !canDelete,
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
        <>
          {items.length > 0 && (
            <Can permission={PERMISSIONS.AGENT_MCP_LIST}>
              <Button
                type="button"
                disabled={download.pending}
                variant="outline"
                size="sm"
                onClick={exportManifest}
              >
                <HugeiconsIcon aria-hidden icon={Download04Icon} />
                {t("json.export")}
              </Button>
            </Can>
          )}
          <Can permission={PERMISSIONS.AGENT_MCP_CREATE}>
            <Button disabled={!options.data} size="sm" onClick={() => setSheet({ step: 1 })}>
              <HugeiconsIcon aria-hidden icon={Add01Icon} />
              {t("create")}
            </Button>
          </Can>
        </>
      }
    >
      {(list.isError || options.isError) && (
        <QueryErrorAlert
          message={t("loadFailed")}
          onRetry={() =>
            void Promise.all([list.refetch(), (canUpdate || canCreate) && options.refetch()])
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
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<"all" | "http" | "sse">
              size="sm"
              value={transport}
              aria-label={t("filterTransport")}
              onValueChange={(next) => {
                if (next) setTransport(next);
              }}
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="all">{controls("filterAll")}</SegmentedControlItem>
              <SegmentedControlItem value="http">{t("transportHttp")}</SegmentedControlItem>
              <SegmentedControlItem value="sse">{t("transportSse")}</SegmentedControlItem>
            </SegmentedControl>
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
        </div>
        <TabsContent key={statusFilter} value={statusFilter}>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] gap-3.5">
            {list.isPending
              ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-[172px] rounded-xl" />)
              : null}
            {visible.map(serverCard)}
            {list.data && !filtered && canCreate ? (
              <Button
                disabled={!options.data}
                variant="outline"
                className="h-full min-h-[172px] flex-col gap-2 rounded-xl border-dashed bg-muted/10 text-muted-foreground shadow-none hover:border-foreground/35 hover:bg-muted/30 hover:text-foreground"
                onClick={() => setSheet({ step: 1 })}
              >
                <span className="flex size-9 items-center justify-center rounded-full bg-muted">
                  <HugeiconsIcon aria-hidden icon={Add01Icon} className="size-5" />
                </span>
                {t("create")}
              </Button>
            ) : null}
            {list.data && !visible.length && (filtered || !canCreate) ? (
              <div className="col-span-full flex min-h-40 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
                {filtered ? t("noResults") : t("emptyTitle")}
                {filtered ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSearch("");
                      setStatusFilter("all");
                      setTransport("all");
                    }}
                  >
                    {keyword && statusFilter === "all" && transport === "all"
                      ? controls("clearSearch")
                      : controls("resetFilters")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </TabsContent>
      </Tabs>
      {sheet && (
        <McpServerSheet
          initialServer={sheet.server}
          initialStep={sheet.step}
          options={options.data}
          onClose={() => setSheet(null)}
        />
      )}
      <ConfirmActionDialog
        confirmText={common("deleteConfirm")}
        controller={confirm}
        description={(target) => t("deleteDescription", { name: target.name, slug: target.slug })}
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/agents/mcp-servers/{slug}", {
                params: { path: { slug: target.slug } },
              }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted", { name: target.name }),
              invalidateKeys: INVALIDATE_SCOPES.agentMcpServers,
            },
          )
        }
        title={t("deleteTitle")}
      />
    </AdminPage>
  );
}
