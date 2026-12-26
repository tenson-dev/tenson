import { ArrowUpRight01Icon, Copy01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button, buttonVariants } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tenson/ui/components/table";
import { toast } from "@tenson/ui/components/toast";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useHasPermission } from "../../lib/authz";
import { useAdminDateTime } from "../../lib/date";
import { useAdminFormat } from "../../lib/format";
import { Can } from "../can";
import { buildFieldDiffRows } from "../logs/audit-diff-sheet";
import { QueryErrorAlert } from "../query-error-alert";
import { AutomationSource } from "./automation-source";
import { DelegationList } from "./delegation-trace";
import { protocolLabels } from "./model-protocols";
import { formatAgentRunDuration } from "./run-duration";
import { RunAuthorization, RunExport, RunTimeline } from "./run-evidence";
import { SandboxSummaries } from "./sandbox-card";

export type AgentRunItem = ApiComponents["schemas"]["AgentRunItem"];
export type AgentRunDetail = ApiComponents["schemas"]["AgentRunDetail"];
export type AgentInterruptItem = ApiComponents["schemas"]["AgentInterruptItem"];

export function getAgentRunStatusVariant(status: AgentRunItem["status"]) {
  switch (status) {
    case "completed":
      return "success" as const;
    case "interrupted":
      return "warning" as const;
    case "failed":
      return "destructive" as const;
    case "running":
      return "info" as const;
    case "aborted":
      return "secondary" as const;
  }
}

export function getAgentRunStatusLabelKey(status: AgentRunItem["status"]) {
  switch (status) {
    case "running":
      return "statusRunning" as const;
    case "interrupted":
      return "statusInterrupted" as const;
    case "completed":
      return "statusCompleted" as const;
    case "failed":
      return "statusFailed" as const;
    case "aborted":
      return "statusAborted" as const;
  }
}

function getInterruptStatusVariant(status: AgentInterruptItem["status"]) {
  switch (status) {
    case "pending":
      return "warning" as const;
    case "resolved":
      return "success" as const;
    case "cancelled":
      return "secondary" as const;
  }
}

function getInterruptDecisionVariant(decision: string | null) {
  switch (decision) {
    case "approved":
      return "success" as const;
    case "rejected":
      return "destructive" as const;
    case "cancelled":
      return "secondary" as const;
    default:
      return "info" as const;
  }
}

export interface AgentRunDetailSheetProps {
  runId: string | null;
  onSelectRun: (runId: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AgentRunDetailSheet({
  runId,
  open,
  onOpenChange,
  onSelectRun,
}: AgentRunDetailSheetProps) {
  const t = useTranslations("agent.runs");
  const auto = useTranslations("agent.automations");
  const tCopilot = useTranslations("shell.copilot");
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const canViewAuditLogs = useHasPermission(PERMISSIONS.LOG_AUDIT_LIST);

  const detailQuery = $api.useQuery(
    "get",
    "/api/agent/runs/{runId}",
    {
      params: { path: { runId: runId ?? "" } },
    },
    {
      enabled: open && runId !== null && runId.length > 0,
    },
  );

  const detail = detailQuery.data;

  async function handleCopyTraceId(traceId: string) {
    try {
      await navigator.clipboard.writeText(traceId);
      toast.success(t("copiedTraceId"));
    } catch {
      toast.error(t("copyTraceIdFailed"));
    }
  }

  function renderInterruptKindLabel(kind: string | null): string {
    switch (kind) {
      case "tool_approval":
      case "tool-approval":
        return t("interruptKindToolApproval");
      case "form":
      case "generic":
        return t("interruptKindGeneric");
      case "client-tool-execution":
        return t("interruptKindClientTool");
      default:
        return kind ?? "—";
    }
  }

  function renderInterruptStatusLabel(status: AgentInterruptItem["status"]): string {
    switch (status) {
      case "pending":
        return t("interruptStatusPending");
      case "resolved":
        return t("interruptStatusResolved");
      case "cancelled":
        return t("interruptStatusCancelled");
    }
  }

  function renderDecisionLabel(decision: string | null): string {
    switch (decision) {
      case "expired":
        return t("inbox.expired");
      case "approved":
        return t("interruptDecisionApproved");
      case "rejected":
        return t("interruptDecisionRejected");
      case "resolved":
        return t("interruptDecisionResolved");
      case "cancelled":
        return t("interruptDecisionCancelled");
      default:
        return decision ?? "—";
    }
  }

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="data-[side=right]:sm:max-w-2xl" side="right">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span>{t("detailTitle")}</span>
            {detail ? (
              <DictBadge variant={getAgentRunStatusVariant(detail.status)}>
                {t(getAgentRunStatusLabelKey(detail.status))}
              </DictBadge>
            ) : null}
            {detail && detail.definitionVersionNumber !== null && (
              <DictBadge variant="secondary">{`v${detail.definitionVersionNumber}`}</DictBadge>
            )}
            {detail?.threadDeleted && <DictBadge variant="secondary">{t("deleted")}</DictBadge>}
          </SheetTitle>
          <SheetDescription>{t("detailDescription")}</SheetDescription>
          {detail && (
            <Can permission={PERMISSIONS.AGENT_RUN_EXPORT}>
              <RunExport runId={detail.runId} />
            </Can>
          )}
        </SheetHeader>

        <SheetBody className="space-y-5 text-xs">
          {detailQuery.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-40 w-full rounded-lg" />
            </div>
          ) : detailQuery.isError ? (
            <QueryErrorAlert
              message={t("detailLoadFailed")}
              onRetry={() => void detailQuery.refetch()}
            />
          ) : detail ? (
            <>
              {detail.chain.length > 1 && (
                <nav aria-label={t("chain")} className="space-y-2">
                  <h3 className="text-sm font-medium">{t("chain")}</h3>
                  <ol className="flex flex-wrap gap-2">
                    {detail.chain.map((item, index) => (
                      <li key={item.runId}>
                        <Button
                          type="button"
                          variant={item.isCurrent ? "secondary" : "outline"}
                          size="xs"
                          aria-current={item.isCurrent ? "step" : undefined}
                          title={item.runId}
                          onClick={() => onSelectRun(item.runId)}
                        >
                          {index + 1}.{" "}
                          {item.isCurrent
                            ? t("current")
                            : t(getAgentRunStatusLabelKey(item.status))}
                        </Button>
                      </li>
                    ))}
                  </ol>
                </nav>
              )}
              {detail.triggerType && (
                <section className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3.5">
                  <h3 className="text-[11px] font-medium text-muted-foreground">
                    {auto("source")}
                  </h3>
                  <AutomationSource run={detail} detail />
                </section>
              )}
              <dl className="grid grid-cols-1 gap-3 rounded-lg border border-border/70 bg-muted/20 p-3.5 sm:grid-cols-2">
                {detail.threadTitle !== detail.automationName && (
                  <div className="sm:col-span-2">
                    <dt className="text-[11px] text-muted-foreground">{t("fieldThreadTitle")}</dt>
                    <dd className="mt-0.5 font-medium text-foreground">
                      {detail.threadTitle.trim() || t("untitledThread")}
                    </dd>
                  </div>
                )}
                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("fieldRunId")}</dt>
                  <dd className="mt-0.5">
                    <code className="font-mono text-[11px] break-all text-foreground select-all">
                      {detail.runId}
                    </code>
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("fieldAgent")}</dt>
                  <dd className="mt-0.5">
                    {detail.agentId === "copilot" ? (
                      <span className="font-medium text-foreground">{tCopilot("title")}</span>
                    ) : (
                      <code className="font-mono text-xs text-foreground">{detail.agentId}</code>
                    )}
                  </dd>
                </div>

                {detail.model ? (
                  <>
                    <div className="break-all">
                      <dt className="text-[11px] text-muted-foreground">{t("fieldModel")}</dt>
                      {detail.model.modelName ? (
                        <dd className="font-medium">{detail.model.modelName}</dd>
                      ) : null}
                      {detail.model.modelId && detail.model.modelId !== detail.model.modelName && (
                        <dd className="font-mono text-muted-foreground select-all">
                          {detail.model.modelId}
                        </dd>
                      )}
                    </div>
                    {detail.model.api ? (
                      <div className="break-all">
                        <dt className="text-[11px] text-muted-foreground">
                          {t("fieldConnection")}
                        </dt>
                        <dd>{protocolLabels[detail.model.api]}</dd>
                        <dd className="font-mono select-all">{detail.model.connectionId}</dd>
                      </div>
                    ) : null}
                    {detail.model.fallbacks.length ? (
                      <div className="sm:col-span-2">
                        <dt className="text-[11px] text-muted-foreground">{t("fieldFallbacks")}</dt>
                        <dd>
                          <ol>
                            {detail.model.fallbacks.map(({ modelId, reason }) => (
                              <li
                                key={modelId}
                                className="flex flex-wrap justify-between gap-2 py-1"
                              >
                                <code className="break-all select-all">{modelId}</code>
                                <span>{t(`reasons.${reason}`)}</span>
                              </li>
                            ))}
                          </ol>
                        </dd>
                      </div>
                    ) : null}
                  </>
                ) : null}
                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("fieldStartedAt")}</dt>
                  <dd className="mt-0.5">{formatDateTime(detail.startedAt)}</dd>
                </div>

                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("fieldFinishedAt")}</dt>
                  <dd className="mt-0.5">
                    {detail.finishedAt ? formatDateTime(detail.finishedAt) : t("inProgress")}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] text-muted-foreground">{t("fieldDuration")}</dt>
                  <dd className="mt-0.5 font-mono">
                    {formatAgentRunDuration(detail.durationMs, formatNumber, t("inProgress"))}
                  </dd>
                </div>

                <div className="sm:col-span-2">
                  <dt className="text-[11px] text-muted-foreground">{t("fieldTraceId")}</dt>
                  <dd className="mt-1">
                    {detail.traceId ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] break-all text-foreground select-all">
                          {detail.traceId}
                        </code>
                        <Button
                          onClick={() => void handleCopyTraceId(detail.traceId!)}
                          size="xs"
                          type="button"
                          variant="outline"
                        >
                          <HugeiconsIcon className="size-3.5" icon={Copy01Icon} strokeWidth={2} />
                          {t("copyTraceId")}
                        </Button>
                        {detail.traceUrl ? (
                          <a
                            className={buttonVariants({ size: "xs", variant: "outline" })}
                            href={detail.traceUrl}
                            rel="noopener noreferrer"
                            target="_blank"
                          >
                            {t("openPhoenixTrace")}
                            <HugeiconsIcon
                              className="size-3.5"
                              icon={ArrowUpRight01Icon}
                              strokeWidth={2}
                            />
                          </a>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </dd>
                </div>
              </dl>

              <RunAuthorization detail={detail} />
              <RunTimeline detail={detail} />
              <SandboxSummaries items={detail.sandboxExecutions} />
              {detail.delegations?.length ? <DelegationList entries={detail.delegations} /> : null}
              <section className="space-y-3">
                <h3 className="text-sm font-medium">
                  {t("interruptsSection", { count: detail.interrupts.length })}
                </h3>

                {detail.interrupts.length === 0 ? (
                  <div className="rounded-lg border border-border/70 bg-muted/20 p-4 text-muted-foreground">
                    {t("noInterruptsDetail")}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {detail.interrupts.map((interrupt) => {
                      const linkedCall = detail.toolCalls.find(
                        (call) => call.interruptId === interrupt.interruptId,
                      );
                      const hasEditedArgs = interrupt.editedArgs !== null;
                      const diffRows = hasEditedArgs
                        ? buildFieldDiffRows(interrupt.originalArgs, interrupt.editedArgs)
                        : [];
                      const changedCount = diffRows.filter(
                        (row) => row.kind !== "unchanged",
                      ).length;

                      return (
                        <article
                          className="space-y-3 rounded-lg border border-border/70 bg-card p-3.5"
                          id={`interrupt-${interrupt.interruptId}`}
                          key={interrupt.interruptId}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-foreground">
                                  {renderInterruptKindLabel(interrupt.kind)}
                                </span>
                                {interrupt.toolName &&
                                interrupt.toolName !== linkedCall?.toolName ? (
                                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                                    {interrupt.toolName}
                                  </code>
                                ) : null}
                                <DictBadge variant={getInterruptStatusVariant(interrupt.status)}>
                                  {renderInterruptStatusLabel(interrupt.status)}
                                </DictBadge>
                                {interrupt.decision ? (
                                  <DictBadge
                                    variant={getInterruptDecisionVariant(interrupt.decision)}
                                  >
                                    {renderDecisionLabel(interrupt.decision)}
                                  </DictBadge>
                                ) : null}
                              </div>
                              <div className="font-mono text-[11px] text-muted-foreground select-all">
                                {t("interruptFieldId")}: {interrupt.interruptId}
                              </div>
                            </div>

                            {canViewAuditLogs ? (
                              <Link
                                className={buttonVariants({ size: "xs", variant: "outline" })}
                                search={{
                                  actorType: "agent",
                                  interruptId: interrupt.interruptId,
                                }}
                                to="/logs/audit"
                              >
                                {t("viewAuditLog")}
                                <HugeiconsIcon
                                  className="size-3.5"
                                  icon={ArrowUpRight01Icon}
                                  strokeWidth={2}
                                />
                              </Link>
                            ) : null}
                          </div>

                          <dl className="grid grid-cols-1 gap-2.5 rounded-md bg-muted/25 p-2.5 sm:grid-cols-2">
                            <div>
                              <dt className="text-[11px] text-muted-foreground">
                                {t("interruptFieldApprover")}
                              </dt>
                              <dd className="mt-0.5 flex flex-wrap items-center gap-1">
                                <span>
                                  {interrupt.approverName ??
                                    interrupt.approverUsername ??
                                    interrupt.approverId ??
                                    "—"}
                                </span>
                                {interrupt.approverUsername ? (
                                  <span className="text-muted-foreground">
                                    @{interrupt.approverUsername}
                                  </span>
                                ) : null}
                                {interrupt.approverArchived ? (
                                  <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
                                ) : null}
                              </dd>
                            </div>

                            <div>
                              <dt className="text-[11px] text-muted-foreground">
                                {t("interruptFieldRequestedAt")}
                              </dt>
                              <dd className="mt-0.5">{formatDateTime(interrupt.requestedAt)}</dd>
                            </div>

                            {interrupt.expiresAt && (
                              <div>
                                <dt className="text-[11px] text-muted-foreground">
                                  {t("inbox.expires")}
                                </dt>
                                <dd className="mt-0.5">{formatDateTime(interrupt.expiresAt)}</dd>
                              </div>
                            )}
                            {interrupt.notifiedAt && (
                              <div>
                                <dt className="text-[11px] text-muted-foreground">
                                  {t("inbox.notified")}
                                </dt>
                                <dd className="mt-0.5">{formatDateTime(interrupt.notifiedAt)}</dd>
                              </div>
                            )}
                            {interrupt.decidedAt ? (
                              <div>
                                <dt className="text-[11px] text-muted-foreground">
                                  {t("interruptFieldDecidedAt")}
                                </dt>
                                <dd className="mt-0.5">{formatDateTime(interrupt.decidedAt)}</dd>
                              </div>
                            ) : null}

                            {interrupt.resolvedAt ? (
                              <div>
                                <dt className="text-[11px] text-muted-foreground">
                                  {t("interruptFieldResolvedAt")}
                                </dt>
                                <dd className="mt-0.5">{formatDateTime(interrupt.resolvedAt)}</dd>
                              </div>
                            ) : null}

                            {interrupt.decisionReason ? (
                              <div className="sm:col-span-2">
                                <dt className="text-[11px] text-muted-foreground">
                                  {t("interruptFieldReason")}
                                </dt>
                                <dd className="mt-0.5 wrap-anywhere text-foreground">
                                  {interrupt.decisionReason}
                                </dd>
                              </div>
                            ) : null}
                          </dl>

                          {hasEditedArgs && diffRows.length > 0 ? (
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between">
                                <span className="font-medium text-foreground">
                                  {t("argsDiffTitle")}
                                </span>
                                <span className="text-[11px] text-muted-foreground">
                                  {t("argsDiffCounts", {
                                    fields: diffRows.length,
                                    changed: changedCount,
                                  })}
                                </span>
                              </div>
                              <div className="overflow-hidden rounded-lg border border-border/70">
                                <Table className="text-xs">
                                  <TableHeader>
                                    <TableRow className="border-border/70 bg-muted/40 text-[11px] text-muted-foreground hover:bg-muted/40">
                                      <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                                        {t("argsColumnField")}
                                      </TableHead>
                                      <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                                        {t("argsColumnOriginal")}
                                      </TableHead>
                                      <TableHead className="h-8 px-2.5 py-2 text-muted-foreground">
                                        {t("argsColumnEdited")}
                                      </TableHead>
                                    </TableRow>
                                  </TableHeader>
                                  <TableBody>
                                    {diffRows.map((row) => (
                                      <TableRow
                                        className={
                                          row.kind === "changed"
                                            ? "bg-amber-500/5"
                                            : row.kind === "added"
                                              ? "bg-emerald-500/5"
                                              : row.kind === "removed"
                                                ? "bg-destructive/5"
                                                : undefined
                                        }
                                        key={row.key}
                                      >
                                        <TableCell className="px-2.5 py-2 align-top font-mono font-medium">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="wrap-anywhere">{row.key}</span>
                                            {row.kind !== "unchanged" ? (
                                              <span
                                                className={cn(
                                                  "shrink-0 rounded px-1 text-[10px] whitespace-nowrap",
                                                  row.kind === "added"
                                                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                                    : row.kind === "removed"
                                                      ? "bg-destructive/15 text-destructive"
                                                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                                                )}
                                              >
                                                {row.kind === "added"
                                                  ? t("argsTagAdded")
                                                  : row.kind === "removed"
                                                    ? t("argsTagRemoved")
                                                    : t("argsTagModified")}
                                              </span>
                                            ) : null}
                                          </div>
                                        </TableCell>
                                        <TableCell className="max-w-[200px] min-w-32 px-2.5 py-2 align-top font-mono wrap-anywhere whitespace-pre-wrap text-muted-foreground">
                                          {row.before}
                                        </TableCell>
                                        <TableCell className="max-w-[200px] min-w-32 px-2.5 py-2 align-top font-mono wrap-anywhere whitespace-pre-wrap text-foreground">
                                          {row.after}
                                        </TableCell>
                                      </TableRow>
                                    ))}
                                  </TableBody>
                                </Table>
                              </div>
                            </div>
                          ) : interrupt.originalArgs !== null &&
                            (linkedCall?.argsSummary == null || linkedCall.argsTruncated) ? (
                            <div className="space-y-1.5">
                              <span className="font-medium text-foreground">
                                {t("argsOriginalTitle")}
                              </span>
                              <ScrollArea className="max-h-48 rounded-lg border border-border/70 bg-muted/30">
                                <pre className="p-2.5 font-mono text-[11px] leading-relaxed wrap-anywhere whitespace-pre-wrap">
                                  {JSON.stringify(interrupt.originalArgs, null, 2)}
                                </pre>
                              </ScrollArea>
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
