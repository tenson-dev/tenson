import {
  AiSparklesIcon,
  ArrowRight01Icon,
  Cancel01Icon,
  Clock01Icon,
  PlusSignIcon,
  Search01Icon,
  Shield01Icon,
  TimeScheduleIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { LiteDebouncer } from "@tanstack/pacer-lite";
import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import { FieldTitle } from "@tenson/ui/components/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@tenson/ui/components/input-group";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useEffect, useId, useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import { AutomationForm, type AutomationPreset } from "../../../components/agent/automation-form";
import { RuleCard, RuleDetail, type RuleAction } from "../../../components/agent/automation-rule";
import { weekdays, type Automation } from "../../../components/agent/automation-schedule";
import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { AdminPage } from "../../../components/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";

const statuses = ["all", "enabled", "paused"] as const;
export const Route = createFileRoute("/_dashboard/agent/automations")({
  validateSearch: z.object({ automationId: z.coerce.number().int().positive().optional() }),
  beforeLoad: requirePermission(PERMISSIONS.AGENT_AUTOMATION_LIST),
  staticData: { breadcrumb: "agent.automations.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.automations.title") }],
  }),
  component: AutomationsPage,
});

function AutomationsPage() {
  const { session } = Route.useRouteContext();
  const { automationId } = Route.useSearch();
  return (
    <AutomationWorkspace
      key={automationId}
      automationId={automationId}
      impersonated={session.impersonatedBy !== null}
    />
  );
}

export function AutomationWorkspace({
  automationId,
  impersonated = false,
}: {
  automationId?: number;
  impersonated?: boolean;
}) {
  const t = useTranslations("agent.automations");
  if (impersonated)
    return (
      <AdminPage title={t("title")}>
        <Alert>
          <AlertDescription>{t("impersonationBlocked")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  return <PersonalWorkspace automationId={automationId} />;
}

function EmptyOnboarding({
  disabled,
  canCreate,
  onSelectTemplate,
}: {
  disabled: boolean;
  canCreate: boolean;
  onSelectTemplate: (preset: AutomationPreset) => void;
}) {
  const t = useTranslations("agent.automations");
  const locale = useLocale();
  const monday = weekdays(locale)[1]!.label;
  const friday = weekdays(locale)[5]!.label;
  const templates = [
    {
      key: "morning",
      icon: TimeScheduleIcon,
      scheduleLabel: t("dailyAt", { time: "09:00" }),
      preset: {
        name: t("templates.morningName"),
        description: t("templates.morningDesc"),
        cronExpression: "0 9 * * *",
        prompt: t("templates.morningPrompt"),
        noticeEnabled: true,
      },
    },
    {
      key: "weekly",
      icon: Clock01Icon,
      scheduleLabel: t("weeklyAt", { day: monday, time: "09:00" }),
      preset: {
        name: t("templates.weeklyName"),
        description: t("templates.weeklyDesc"),
        cronExpression: "0 9 * * 1",
        prompt: t("templates.weeklyPrompt"),
        noticeEnabled: true,
      },
    },
    {
      key: "knowledge",
      icon: AiSparklesIcon,
      scheduleLabel: t("weeklyAt", { day: friday, time: "17:00" }),
      preset: {
        name: t("templates.knowledgeName"),
        description: t("templates.knowledgeDesc"),
        cronExpression: "0 17 * * 5",
        prompt: t("templates.knowledgePrompt"),
        noticeEnabled: true,
      },
    },
  ] as const;

  return (
    <section className="rounded-xl border border-border/80 bg-card px-6 py-10 shadow-2xs sm:px-10 sm:py-12">
      <div className="mx-auto max-w-3xl space-y-8">
        <div className="flex flex-col items-center text-center">
          <div className="mb-4 flex size-12 items-center justify-center rounded-xl border border-border/70 bg-muted/40 text-foreground shadow-2xs">
            <HugeiconsIcon aria-hidden icon={TimeScheduleIcon} className="size-6" />
          </div>
          <h2 className="text-lg font-semibold tracking-tight">{t("empty")}</h2>
          <p className="mt-1.5 max-w-lg text-sm text-muted-foreground">{t("emptyHint")}</p>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-3">
          {templates.map(({ key, icon, scheduleLabel, preset }) => (
            <button
              key={key}
              type="button"
              disabled={!canCreate || disabled}
              onClick={() => onSelectTemplate(preset)}
              className="group flex flex-col justify-between rounded-xl border border-border/80 bg-background/60 p-4 text-start transition-all hover:border-primary/50 hover:bg-muted/25 hover:shadow-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60"
            >
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-muted/70 text-foreground">
                    <HugeiconsIcon aria-hidden icon={icon} className="size-4" />
                  </span>
                  <Badge variant="secondary" className="font-mono text-[11px] font-normal">
                    {scheduleLabel}
                  </Badge>
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-medium text-foreground">{preset.name}</div>
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {preset.description}
                  </p>
                </div>
              </div>
              {canCreate && (
                <div className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-primary">
                  <span>{t("useTemplate")}</span>
                  <HugeiconsIcon
                    aria-hidden
                    icon={ArrowRight01Icon}
                    className="size-3.5 transition-transform group-hover:translate-x-0.5"
                  />
                </div>
              )}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function PersonalWorkspace({ automationId }: { automationId?: number }) {
  const t = useTranslations("agent.automations");
  const canCreate = useHasPermission(PERMISSIONS.AGENT_AUTOMATION_CREATE);
  const statusId = useId();
  const [status, setStatus] = useState<(typeof statuses)[number]>("all");
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [selectedId, setSelectedId] = useState(automationId);
  const debounce = useMemo(() => new LiteDebouncer(setKeyword, { wait: 200 }), []);
  useEffect(() => {
    debounce.maybeExecute(search.trim());
    return debounce.cancel;
  }, [search, debounce]);

  const options = $api.useQuery("get", "/api/agent/automations/options");
  const list = $api.useInfiniteQuery(
    "get",
    "/api/agent/automations",
    {
      params: {
        query: {
          keyword: keyword || undefined,
          status: status === "all" ? undefined : status,
          pageSize: 20,
        },
      },
    },
    {
      initialPageParam: 1,
      pageParamName: "page",
      refetchInterval: 15000,
      getNextPageParam: ({ page, pageSize, total }) =>
        page * pageSize < total ? page + 1 : undefined,
    },
  );
  const rules = list.data?.pages.flatMap((page) => page.items) ?? [];
  const selected = rules.find((r) => r.id === selectedId);
  // A link from the Run console can target an older rule outside the first page.
  const linked = $api.useQuery(
    "get",
    "/api/agent/automations/{id}",
    { params: { path: { id: automationId! } } },
    {
      enabled: !!automationId && selectedId === automationId && !selected && !!list.data,
      refetchInterval: 15000,
    },
  );
  const active = selected ?? (selectedId && selectedId === automationId ? linked.data : rules[0]);
  const [dialog, setDialog] = useState<{
    editing: Automation | null;
    preset?: AutomationPreset;
  } | null>(null);
  const action = useApiAction();
  const confirm = useConfirmAction<RuleAction>();
  const config = {
    invalidateKeys: INVALIDATE_SCOPES.agentAutomations,
    fallbackError: t("failedAction"),
  };
  function toggle(rule: Automation) {
    void action.run(
      (api) =>
        api.PATCH("/api/agent/automations/{id}/status", {
          params: { path: { id: rule.id } },
          body: { status: rule.status === "enabled" ? "paused" : "enabled" },
        }),
      {
        ...config,
        successMessage: t("saved"),
        onSuccess: () => {
          if (status !== "all") setSelectedId(undefined);
        },
      },
    );
  }
  function clearFilters() {
    setSearch("");
    setKeyword("");
    setStatus("all");
    setSelectedId(undefined);
  }
  const hasFilters = Boolean(keyword || status !== "all");
  const isFirstRunEmpty =
    !list.isPending && !list.isError && !!list.data && rules.length === 0 && !hasFilters;

  return (
    <AdminPage
      title={
        <span className="flex flex-wrap items-center gap-2">
          {t("title")}
          <Badge variant="secondary">
            <HugeiconsIcon
              aria-hidden
              icon={Shield01Icon}
              className="size-3.5 text-emerald-700 dark:text-emerald-400"
            />
            {t("privateBadge")}
          </Badge>
        </span>
      }
      description={t("subtitle")}
      actions={
        <Can permission={PERMISSIONS.AGENT_AUTOMATION_CREATE}>
          <Button size="sm" disabled={!options.data} onClick={() => setDialog({ editing: null })}>
            <HugeiconsIcon aria-hidden icon={PlusSignIcon} />
            {t("create")}
          </Button>
        </Can>
      }
    >
      {options.isError && (
        <QueryErrorAlert message={t("loadError")} onRetry={() => void options.refetch()} />
      )}
      {list.isError && (
        <QueryErrorAlert message={t("loadError")} onRetry={() => void list.refetch()} />
      )}
      {isFirstRunEmpty ? (
        <EmptyOnboarding
          canCreate={canCreate}
          disabled={!options.data}
          onSelectTemplate={(preset) =>
            setDialog({
              editing: null,
              preset: { ...preset, agentSlug: options.data?.agents[0]?.slug },
            })
          }
        />
      ) : (
        <div className="grid min-h-[calc(100dvh-14rem)] overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs lg:grid-cols-[336px_minmax(0,1fr)]">
          <aside className="flex min-w-0 flex-col border-b bg-muted/20 lg:border-e lg:border-b-0">
            <div className="space-y-2.5 border-b p-3">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <HugeiconsIcon aria-hidden icon={Search01Icon} className="size-4" />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  maxLength={100}
                  value={search}
                  aria-label={t("search")}
                  placeholder={t("search")}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setSelectedId(undefined);
                  }}
                />
                {search && (
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      size="icon-xs"
                      aria-label={t("clearSearch")}
                      onClick={() => {
                        setSearch("");
                        setKeyword("");
                        setSelectedId(undefined);
                      }}
                    >
                      <HugeiconsIcon aria-hidden icon={Cancel01Icon} />
                    </InputGroupButton>
                  </InputGroupAddon>
                )}
              </InputGroup>
              <FieldTitle id={statusId} className="sr-only">
                {t("status")}
              </FieldTitle>
              <SegmentedControl
                fullWidth
                size="sm"
                aria-labelledby={statusId}
                value={status}
                onValueChange={(next) => {
                  if (next) {
                    setStatus(next);
                    setSelectedId(undefined);
                  }
                }}
              >
                <SegmentedControlIndicator />
                {statuses.map((value) => (
                  <SegmentedControlItem key={value} value={value}>
                    {t(value)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
            {list.isPending ? (
              <div className="space-y-3 p-3">
                <Skeleton className="h-24 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
              </div>
            ) : rules.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-4 py-10 text-center">
                <p className="text-sm font-medium text-foreground">{t("noMatches")}</p>
                <p className="mt-1 text-xs text-muted-foreground">{t("noMatchesHint")}</p>
                {hasFilters && (
                  <Button variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
                    {t("clearFilters")}
                  </Button>
                )}
              </div>
            ) : (
              <ScrollArea className="max-h-[38dvh] flex-1 lg:max-h-[calc(100dvh-20.5rem)]">
                <div className="divide-y divide-border/70">
                  {rules.map((rule) => (
                    <RuleCard
                      key={rule.id}
                      rule={rule}
                      selected={active?.id === rule.id}
                      onSelect={() => setSelectedId(rule.id)}
                      onToggle={() => toggle(rule)}
                      pending={action.pending}
                    />
                  ))}
                </div>
                {list.hasNextPage && (
                  <div className="border-t p-3">
                    <Button
                      className="w-full"
                      size="sm"
                      variant="outline"
                      disabled={list.isFetching}
                      onClick={() => void list.fetchNextPage()}
                    >
                      {t("more")}
                    </Button>
                  </div>
                )}
              </ScrollArea>
            )}
          </aside>

          {active ? (
            <RuleDetail
              key={active.id}
              rule={active}
              onAction={confirm.request}
              onEdit={() => setDialog({ editing: active })}
              canEdit={!!options.data}
            />
          ) : linked.isError && selectedId === automationId ? (
            <div className="p-6">
              <QueryErrorAlert message={t("loadError")} onRetry={() => void linked.refetch()} />
            </div>
          ) : list.isPending || linked.isFetching ? (
            <div className="space-y-4 p-6">
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <p className="text-sm font-medium text-foreground">{t("noMatches")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("noMatchesHint")}</p>
              {hasFilters && (
                <Button variant="outline" size="sm" className="mt-4" onClick={clearFilters}>
                  {t("clearFilters")}
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {dialog && options.data && (
        <AutomationForm
          editing={dialog.editing}
          preset={dialog.preset}
          options={options.data}
          onClose={() => setDialog(null)}
          onCreated={() => {
            setSearch("");
            setKeyword("");
            setStatus("all");
            setSelectedId(undefined);
          }}
        />
      )}
      <ConfirmActionDialog
        controller={confirm}
        title={({ kind }) => t(kind)}
        confirmText={({ kind }) => t(kind)}
        description={({ kind, rule }) =>
          t(kind === "delete" ? "deleteHint" : kind === "test" ? "testHint" : "runHint", {
            name: rule.name,
          })
        }
        variant={({ kind }) => (kind === "delete" ? "destructive" : "default")}
        onConfirm={({ kind, rule }, execute) => {
          const params = { path: { id: rule.id } };
          if (kind === "delete")
            return execute((api) => api.DELETE("/api/agent/automations/{id}", { params }), {
              ...config,
              successMessage: t("deleted"),
              onSuccess: () => setSelectedId(undefined),
            });
          return execute(
            (api) =>
              api.POST("/api/agent/automations/{id}/run", {
                params,
                body: { skipDelivery: kind === "test" },
              }),
            { ...config, successMessage: t("queued") },
          );
        }}
      />
    </AdminPage>
  );
}
