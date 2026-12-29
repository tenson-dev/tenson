import {
  AiSparklesIcon,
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
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@tenson/ui/components/dialog";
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
import { Textarea } from "@tenson/ui/components/textarea";
import { useContext, useEffect, useId, useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { z } from "zod";

import {
  AutomationEditorDialog,
  type AutomationPreset,
} from "../../../components/agent/automations/automation-form";
import {
  RuleCard,
  AutomationDetailSheet,
  type RuleAction,
} from "../../../components/agent/automations/automation-rule";
import {
  weekdays,
  type Automation,
} from "../../../components/agent/automations/automation-schedule";
import { ScheduleLaunch } from "../../../components/agent/automations/schedule-launch";
import { Can } from "../../../components/auth/can";
import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../../components/feedback/query-error-alert";
import { AdminPage } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { useApiAction } from "../../../lib/api/api-action";
import { ApiHttpError } from "../../../lib/api/api-error";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";

const statuses = ["all", "enabled", "paused"] as const;
export const Route = createFileRoute("/_dashboard/agent/automations")({
  validateSearch: z.object({
    runId: z.string().optional(),
    automationId: z.coerce.number().int().positive().optional(),
  }),
  beforeLoad: requirePermission(PERMISSIONS.AGENT_AUTOMATION_LIST),
  staticData: { breadcrumb: "agent.automations.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.automations.title") }],
  }),
  component: AutomationsPage,
});

function AutomationsPage() {
  const { session } = Route.useRouteContext();
  const { automationId, runId } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AutomationWorkspace
      onCloseLink={() => void navigate({ search: {}, replace: true })}
      runId={runId}
      automationId={automationId}
      impersonated={session.impersonatedBy !== null}
    />
  );
}

export function AutomationWorkspace({
  automationId,
  runId,
  onCloseLink,
  impersonated = false,
}: {
  automationId?: number;
  runId?: string;
  onCloseLink?: () => void;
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
  return <PersonalWorkspace automationId={automationId} runId={runId} onCloseLink={onCloseLink} />;
}

function useAutomationTemplates() {
  const t = useTranslations("agent.automations");
  const locale = useLocale();
  const monday = weekdays(locale)[1]!.label;
  const friday = weekdays(locale)[5]!.label;
  return [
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
}

function Inspirations({
  onSelect,
  layout = "chips",
}: {
  onSelect: (preset: AutomationPreset) => void;
  layout?: "chips" | "cards";
}) {
  const templates = useAutomationTemplates();

  if (layout === "cards") {
    return (
      <div className="grid w-full max-w-3xl gap-3 text-start sm:grid-cols-3">
        {templates.map(({ key, icon, preset, scheduleLabel }) => (
          <button
            key={key}
            type="button"
            className="group flex cursor-pointer flex-col gap-2 rounded-xl border border-border/80 bg-card p-4 text-start shadow-2xs transition-colors hover:border-primary/40 hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => onSelect({ ...preset, prompt: scheduleLabel + " · " + preset.prompt })}
          >
            <div className="flex items-center gap-2">
              <span className="rounded-lg bg-primary/10 p-1.5 text-primary">
                <HugeiconsIcon icon={icon} aria-hidden className="size-4" />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {preset.name}
              </span>
            </div>
            <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {preset.description}
            </p>
            <span className="mt-auto pt-1 text-[11px] font-medium text-muted-foreground">
              {scheduleLabel}
            </span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {templates.map(({ key, icon, preset, scheduleLabel }) => (
        <Button
          key={key}
          type="button"
          size="xs"
          variant="outline"
          className="h-auto max-w-full rounded-lg px-2.5 py-1.5 text-xs whitespace-normal"
          onClick={() => onSelect({ ...preset, prompt: scheduleLabel + " · " + preset.prompt })}
        >
          <HugeiconsIcon icon={icon} aria-hidden className="size-3.5" />
          {preset.name}
        </Button>
      ))}
    </div>
  );
}

function AutomationCreateDialog({
  initial,
  onClose,
  onManual,
}: {
  initial?: AutomationPreset;
  onClose: () => void;
  onManual: (preset?: AutomationPreset) => void;
}) {
  const t = useTranslations("agent.automations");
  const launch = useContext(ScheduleLaunch);
  const [preset, setPreset] = useState(initial);
  const [text, setText] = useState(initial?.prompt ?? "");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex max-h-[82dvh] min-w-0 flex-col overflow-hidden sm:max-w-[540px]">
        <DialogHeader>
          <DialogTitle>{t("describe")}</DialogTitle>
        </DialogHeader>
        <ScrollArea
          className="-me-3 min-h-0 min-w-0"
          viewportRender={<div className="overflow-x-hidden! py-1 ps-1 pe-4" />}
        >
          <div className="min-w-0 space-y-3.5">
            <Textarea
              aria-label={t("describe")}
              placeholder={t("example")}
              className="max-h-48 min-h-28 resize-none"
              maxLength={8000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <Inspirations
              onSelect={(next) => {
                setPreset(next);
                setText(next.prompt);
              }}
            />
          </div>
        </ScrollArea>
        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <Button
            variant="outline"
            onClick={() =>
              onManual(
                text.trim()
                  ? {
                      name: "",
                      description: "",
                      cronExpression: "0 9 * * *",
                      ...preset,
                      prompt: text.trim(),
                    }
                  : undefined,
              )
            }
          >
            {t("manualSetup")}
          </Button>
          <Button
            disabled={!text.trim() || !launch}
            onClick={() => {
              onClose();
              launch?.start(
                t("instruction", {
                  text: text.trim(),
                  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                }),
              );
            }}
          >
            <HugeiconsIcon icon={AiSparklesIcon} aria-hidden />
            {t("ask")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonalWorkspace({
  automationId,
  runId,
  onCloseLink,
}: {
  automationId?: number;
  runId?: string;
  onCloseLink?: () => void;
}) {
  const [create, setCreate] = useState<{ initial?: AutomationPreset } | null>(null);
  const t = useTranslations("agent.automations");
  const common = useTranslations("system.common");
  const canCreate = useHasPermission(PERMISSIONS.AGENT_AUTOMATION_CREATE);
  const statusId = useId();
  const [status, setStatus] = useState<(typeof statuses)[number]>("all");
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [selectedId, setSelectedId] = useState(automationId);
  const [linkedSelection, setLinkedSelection] = useState({ automationId, runId });
  if (automationId !== linkedSelection.automationId || runId !== linkedSelection.runId) {
    setLinkedSelection({ automationId, runId });
    setSelectedId(automationId);
  }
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
  const isNotFound = (error: unknown) => error instanceof ApiHttpError && error.statusCode === 404;
  // A link from the Run console can target an older rule outside the first page.
  const linked = $api.useQuery(
    "get",
    "/api/agent/automations/{id}",
    { params: { path: { id: automationId! } } },
    {
      enabled: !!automationId && selectedId === automationId && !selected && !!list.data,
      retry: (count, error) => !isNotFound(error) && count < 2,
      refetchInterval: (query) => (isNotFound(query.state.error) ? false : 15000),
    },
  );
  const linkedNotFound = linked.isError && isNotFound(linked.error);
  const active = selected ?? (selectedId && selectedId === automationId ? linked.data : undefined);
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
          <Button size="sm" disabled={!options.data} onClick={() => setCreate({})}>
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
      {linked.isError &&
        selectedId === automationId &&
        (linkedNotFound ? (
          <Alert className="flex items-center justify-between gap-3">
            <AlertDescription>{t("notFound")}</AlertDescription>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setSelectedId(undefined);
                onCloseLink?.();
              }}
            >
              {t("dismiss")}
            </Button>
          </Alert>
        ) : (
          <QueryErrorAlert message={t("loadError")} onRetry={() => void linked.refetch()} />
        ))}
      {isFirstRunEmpty ? (
        <section className="flex flex-col items-center gap-6 rounded-xl border border-dashed border-border/80 bg-muted/15 px-6 py-12 text-center">
          <div className="flex flex-col items-center gap-2.5">
            <span className="rounded-xl bg-primary/10 p-3 text-primary">
              <HugeiconsIcon icon={TimeScheduleIcon} aria-hidden className="size-6" />
            </span>
            <h2 className="text-base font-semibold text-foreground">{t("empty")}</h2>
            <p className="max-w-md text-sm text-muted-foreground">{t("emptyHint")}</p>
            {canCreate && (
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" disabled={!options.data} onClick={() => setCreate({})}>
                  <HugeiconsIcon icon={AiSparklesIcon} aria-hidden />
                  {t("ask")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!options.data}
                  onClick={() => setDialog({ editing: null })}
                >
                  {t("manualSetup")}
                </Button>
              </div>
            )}
          </div>
          {canCreate && (
            <Inspirations layout="cards" onSelect={(initial) => setCreate({ initial })} />
          )}
        </section>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <InputGroup className="w-full sm:w-56">
            <InputGroupAddon align="inline-start">
              <HugeiconsIcon aria-hidden icon={Search01Icon} className="size-4" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              className="[&::-webkit-search-cancel-button]:hidden"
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
      )}
      {list.isPending ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : !isFirstRunEmpty ? (
        <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rules.map((rule) => (
            <RuleCard
              key={rule.id}
              rule={rule}
              pending={action.pending}
              onToggle={() => toggle(rule)}
              onSelect={() => setSelectedId(rule.id)}
              onAction={confirm.request}
              onEdit={() => setDialog({ editing: rule })}
            />
          ))}
          {hasFilters && !rules.length ? (
            <div className="col-span-full flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/80 bg-muted/10 px-6 py-12 text-center">
              <p className="text-sm font-medium text-foreground">{t("noMatches")}</p>
              <p className="text-xs text-muted-foreground">{t("noMatchesHint")}</p>
              <Button variant="outline" size="sm" className="mt-2" onClick={clearFilters}>
                {t("clearFilters")}
              </Button>
            </div>
          ) : (
            canCreate && (
              <button
                type="button"
                disabled={!options.data}
                className="flex min-h-40 w-full cursor-pointer flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border bg-muted/10 p-4 text-sm font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => setCreate({})}
              >
                <HugeiconsIcon icon={PlusSignIcon} className="size-5" aria-hidden />
                {t("create")}
              </button>
            )
          )}
        </div>
      ) : null}
      {list.hasNextPage && (
        <Button
          variant="outline"
          disabled={list.isFetching}
          onClick={() => void list.fetchNextPage()}
        >
          {t("more")}
        </Button>
      )}
      {active && (
        <AutomationDetailSheet
          rule={active}
          runId={active.id === automationId ? runId : undefined}
          onAction={confirm.request}
          onToggle={() => toggle(active)}
          pending={action.pending}
          onEdit={() => setDialog({ editing: active })}
          canEdit={!!options.data}
          onClose={() => {
            setSelectedId(undefined);
            if (automationId) onCloseLink?.();
          }}
        />
      )}
      {create && (
        <AutomationCreateDialog
          initial={create.initial}
          onClose={() => setCreate(null)}
          onManual={(preset) => {
            setCreate(null);
            setDialog({
              editing: null,
              preset: preset ? { ...preset, agentSlug: options.data?.agents[0]?.slug } : undefined,
            });
          }}
        />
      )}
      {dialog && options.data && (
        <AutomationEditorDialog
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
        confirmText={({ kind }) =>
          kind === "delete" ? common("deleteConfirm") : t(`${kind}Confirm`)
        }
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
