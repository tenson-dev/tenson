import { ArrowDown01Icon, ArrowUpRight01Icon, TimeScheduleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button, buttonVariants } from "@tenson/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAdminDateTime } from "../../lib/date";
import { useAdminFormat } from "../../lib/format";
import { Can } from "../can";
import { QueryErrorAlert } from "../query-error-alert";
import { deliveryVariant } from "./automation-source";
import { getAgentRunStatusLabelKey, getAgentRunStatusVariant } from "./run-detail-sheet";
import { formatAgentRunDuration } from "./run-duration";

type Briefing = ApiComponents["schemas"]["AgentAutomationBriefing"];

export const statusDot = {
  running: "bg-primary",
  completed: "bg-emerald-500",
  failed: "bg-destructive",
  interrupted: "bg-amber-500",
  aborted: "bg-muted-foreground",
} satisfies Record<Briefing["status"], string>;

function BriefingCard({ run }: { run: Briefing }) {
  const t = useTranslations("agent.automations");
  const runs = useTranslations("agent.runs");
  const date = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  return (
    <li className="relative ps-5 pb-4 before:absolute before:inset-y-0 before:start-1 before:border-s before:border-border/70 last:pb-0 last:before:h-6">
      <span
        aria-hidden
        className={`absolute start-0 top-4.5 size-2 rounded-full ring-4 ring-card ${statusDot[run.status]}`}
      />
      <article className="space-y-3 rounded-xl border border-border/80 bg-background/60 p-4 transition-colors hover:border-border">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <time dateTime={run.startedAt} className="font-semibold text-foreground tabular-nums">
              {date(run.startedAt)}
            </time>
            <DictBadge variant={run.skipDelivery ? "info" : "secondary"}>
              {t(run.skipDelivery ? "test" : run.triggerType)}
            </DictBadge>
            <DictBadge variant={getAgentRunStatusVariant(run.status)}>
              {runs(getAgentRunStatusLabelKey(run.status))}
            </DictBadge>
            <span className="font-mono text-muted-foreground tabular-nums">
              {formatAgentRunDuration(run.durationMs, formatNumber, "—")}
            </span>
          </div>
          {run.deliveryResults.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {run.deliveryResults.map((result) => (
                <DictBadge key={result.channel} variant={deliveryVariant(result.status)}>
                  {t(result.channel)} · {t(result.status)}
                </DictBadge>
              ))}
            </div>
          )}
        </div>
        {run.summary ? (
          <div className="rounded-lg border border-border/60 bg-muted/25 px-3.5 py-3 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground">
            {run.summary}
          </div>
        ) : run.status === "running" ? (
          <div className="space-y-2 rounded-lg border border-border/50 bg-muted/20 p-3.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : null}
        {run.deliveryResults.map(
          (result) =>
            result.error && (
              <p key={result.channel} className="text-xs text-destructive">
                {t(result.channel)} · {result.error}
              </p>
            ),
        )}
        <Collapsible>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <Can permission={PERMISSIONS.AGENT_CHAT}>
              <Link
                className={buttonVariants({ size: "xs", variant: "link", className: "px-0" })}
                to="/agent/chat"
                search={{ agentId: run.agentId, threadId: run.threadId }}
              >
                {t("openChat")}
                <HugeiconsIcon aria-hidden icon={ArrowUpRight01Icon} />
              </Link>
            </Can>
            <CollapsibleTrigger className="group ms-auto flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              {t("technical")}
              <HugeiconsIcon
                aria-hidden
                icon={ArrowDown01Icon}
                className="size-3.5 transition-transform group-aria-expanded:rotate-180"
              />
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent>
            <dl className="mt-2.5 grid gap-3 rounded-lg border border-border/60 bg-muted/30 p-3 text-xs wrap-anywhere sm:grid-cols-3">
              <div>
                <dt className="mb-1 text-muted-foreground">{t("modelUsage")}</dt>
                <dd className="font-mono text-[11px]">
                  {run.modelName ?? run.modelId ?? "—"} ·{" "}
                  {run.totalTokens === null
                    ? "—"
                    : t("tokenCount", { count: formatNumber(run.totalTokens) })}
                </dd>
              </div>
              <div>
                <dt className="mb-1 text-muted-foreground">{t("readTools")}</dt>
                <dd className="font-mono text-[11px]">{run.toolNames.join(", ") || "—"}</dd>
              </div>
              <div>
                <dt className="mb-1 text-muted-foreground">{t("threadId")}</dt>
                <dd className="font-mono text-[11px]">{run.threadId}</dd>
              </div>
            </dl>
          </CollapsibleContent>
        </Collapsible>
      </article>
    </li>
  );
}

export function AutomationHistory({ id, onTest }: { id: number; onTest: () => void }) {
  const t = useTranslations("agent.automations");
  const { formatNumber } = useAdminFormat();
  const history = $api.useInfiniteQuery(
    "get",
    "/api/agent/automations/{id}/runs",
    { params: { path: { id }, query: { pageSize: 10 } } },
    {
      initialPageParam: 1,
      pageParamName: "page",
      refetchInterval: 5000,
      getNextPageParam: ({ page, pageSize, total }) =>
        page * pageSize < total ? page + 1 : undefined,
    },
  );
  const pages = history.data?.pages;
  const total = pages?.[0]?.total;
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {t("history")}
          {total !== undefined && (
            <span className="ms-1.5 font-normal text-muted-foreground">
              ({formatNumber(total)})
            </span>
          )}
        </h3>
        <span className="text-xs text-muted-foreground">{t("historyHint")}</span>
      </div>
      {history.isError && (
        <QueryErrorAlert message={t("loadError")} onRetry={() => void history.refetch()} />
      )}
      {history.isPending && (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </div>
      )}
      {total === 0 && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/15 px-6 py-12 text-center">
          <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <HugeiconsIcon aria-hidden icon={TimeScheduleIcon} className="size-5" />
          </div>
          <p className="text-sm font-medium text-foreground">{t("noHistory")}</p>
          <p className="mt-1 max-w-sm text-xs text-muted-foreground">{t("noHistoryHint")}</p>
          <Can permission={PERMISSIONS.AGENT_AUTOMATION_RUN}>
            <Button variant="outline" size="sm" className="mt-4" onClick={onTest}>
              {t("tryOnce")}
            </Button>
          </Can>
        </div>
      )}
      {pages && total !== 0 && (
        <ol>
          {pages
            .flatMap((page) => page.items)
            .map((run) => (
              <BriefingCard key={run.runId} run={run} />
            ))}
        </ol>
      )}
      {history.hasNextPage && (
        <Button
          variant="outline"
          className="w-full"
          disabled={history.isFetching}
          onClick={() => void history.fetchNextPage()}
        >
          {t("more")}
        </Button>
      )}
    </section>
  );
}
