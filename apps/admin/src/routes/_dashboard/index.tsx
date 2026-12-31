import {
  Activity01Icon,
  AiSparklesIcon,
  Alert02Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Audit01Icon,
  CheckmarkCircle02Icon,
  Settings01Icon,
  ShieldUserIcon,
  TimeScheduleIcon,
  UserGroupIcon,
  WorkflowSquare03Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PERMISSIONS, type PermissionCode, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Avatar, AvatarFallback } from "@tenson/ui/components/avatar";
import { buttonVariants } from "@tenson/ui/components/button";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { ChatSetup } from "../../components/agent/chat/chat-setup";
import { useAgentCapabilitiesQuery } from "../../components/agent/shared/capabilities";
import { QueryErrorAlert } from "../../components/feedback/query-error-alert";
import { getUserInitials } from "../../components/layout/user-menu";
import { ActivityTrendCard } from "../../components/workbench/activity-trend-card";
import { UnreadSummaryCard } from "../../components/workbench/unread-summary-card";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { $api } from "../../lib/api/client";
import { useAuthz, useHasPermission } from "../../lib/auth/authz";
import { useAdminDateTime } from "../../lib/i18n/date";
import { useAdminFormat } from "../../lib/i18n/format";
import type { AdminRoutePath } from "../../lib/layout/menu";

export const Route = createFileRoute("/_dashboard/")({
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "shell.dashboard") }],
  }),
  component: DashboardHomePage,
});

interface KpiCardItem {
  id: string;
  label: string;
  value: string;
  subtext: string;
  icon: IconSvgElement;
  to: AdminRoutePath;
  search?: Record<string, unknown>;
  tone?: "default" | "warning" | "destructive" | "success";
}

interface QuickShortcutItem {
  id: string;
  labelKey: PermissionCode;
  to: AdminRoutePath;
  icon: IconSvgElement;
  permission: PermissionCode;
  blockImpersonation?: boolean;
}

const QUICK_SHORTCUTS: readonly QuickShortcutItem[] = [
  {
    id: "chat",
    labelKey: PERMISSIONS.AGENT_CHAT,
    to: "/agent/chat",
    icon: AiSparklesIcon,
    permission: PERMISSIONS.AGENT_CHAT,
    blockImpersonation: true,
  },
  {
    id: "automations",
    labelKey: PERMISSIONS.AGENT_AUTOMATION_LIST,
    to: "/agent/automations",
    icon: WorkflowSquare03Icon,
    permission: PERMISSIONS.AGENT_AUTOMATION_LIST,
    blockImpersonation: true,
  },
  {
    id: "users",
    labelKey: PERMISSIONS.SYSTEM_USER_LIST,
    to: "/system/users",
    icon: UserGroupIcon,
    permission: PERMISSIONS.SYSTEM_USER_LIST,
  },
  {
    id: "roles",
    labelKey: PERMISSIONS.SYSTEM_ROLE_LIST,
    to: "/system/roles",
    icon: ShieldUserIcon,
    permission: PERMISSIONS.SYSTEM_ROLE_LIST,
  },
  {
    id: "jobs",
    labelKey: PERMISSIONS.MONITOR_JOB_LIST,
    to: "/monitor/jobs",
    icon: TimeScheduleIcon,
    permission: PERMISSIONS.MONITOR_JOB_LIST,
  },
  {
    id: "audit",
    labelKey: PERMISSIONS.LOG_AUDIT_LIST,
    to: "/logs/audit",
    icon: Audit01Icon,
    permission: PERMISSIONS.LOG_AUDIT_LIST,
  },
  {
    id: "settings",
    labelKey: PERMISSIONS.SYSTEM_SETTING_READ,
    to: "/system/settings",
    icon: Settings01Icon,
    permission: PERMISSIONS.SYSTEM_SETTING_READ,
  },
];

function DashboardHomePage() {
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const t = useTranslations("workbench");
  const tPerms = useTranslations("permissions");
  const { session } = Route.useRouteContext();
  const authz = useAuthz();
  const impersonated = session.impersonatedBy !== null;
  const [days, setDays] = useState<"7" | "30">("7");

  const canChat = useHasPermission(PERMISSIONS.AGENT_CHAT) && !impersonated;
  const canListRuns = useHasPermission(PERMISSIONS.AGENT_RUN_LIST);
  const canListUsers = useHasPermission(PERMISSIONS.SYSTEM_USER_LIST);
  const canListJobLogs = useHasPermission(PERMISSIONS.MONITOR_JOB_LOG_LIST);
  const canListWebhooks = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_LIST);
  const canListLoginLogs = useHasPermission(PERMISSIONS.LOG_LOGIN_LIST);
  const canListAuditLogs = useHasPermission(PERMISSIONS.LOG_AUDIT_LIST);
  const canListAutomations = useHasPermission(PERMISSIONS.AGENT_AUTOMATION_LIST) && !impersonated;

  const hasTrendPermission = canListRuns || canListAuditLogs || canListLoginLogs;
  const expectedKpiCount =
    Number(canListUsers) +
    Number(canListRuns) +
    Number(canChat || canListRuns) +
    Number(canListJobLogs || canListWebhooks || canListLoginLogs);

  const overviewQuery = $api.useQuery("get", "/api/dashboard/overview", {
    params: { query: { days } },
  });
  const overview = overviewQuery.data;

  const kpiCards: KpiCardItem[] = [];
  if (overview?.users) {
    const parts: string[] = [];
    if (overview.users.onlineSessions !== null) {
      parts.push(t("kpiOnlineSessions", { count: overview.users.onlineSessions }));
    }
    if (overview.users.disabled > 0) {
      parts.push(t("kpiDisabledUsers", { count: overview.users.disabled }));
    }
    kpiCards.push({
      id: "users",
      label: t("kpiUsersTitle"),
      value: formatNumber(overview.users.total),
      subtext: parts.length > 0 ? parts.join(" · ") : t("kpiUsersScopedHint"),
      icon: UserGroupIcon,
      to: "/system/users",
    });
  }

  if (overview?.agent && overview.agent.runs7d !== null) {
    const parts: string[] = [];
    if (overview.agent.tokens7d !== null) {
      parts.push(
        t("kpiTokens7d", {
          count: formatNumber(overview.agent.tokens7d, { notation: "compact" }),
        }),
      );
    }
    if ((overview.agent.failedRuns7d ?? 0) > 0) {
      parts.push(t("kpiFailedRuns", { count: overview.agent.failedRuns7d ?? 0 }));
    }
    kpiCards.push({
      id: "agent-runs",
      label: t("kpiAgentRunsTitle"),
      value: formatNumber(overview.agent.runs7d),
      subtext: parts.length > 0 ? parts.join(" · ") : t("kpiAgentRunsHealthy"),
      icon: Activity01Icon,
      to: "/agent/runs",
    });
  }

  if (overview?.agent && overview.agent.pendingApprovals !== null) {
    const count = overview.agent.pendingApprovals;
    kpiCards.push({
      id: "approvals",
      label: t("kpiApprovalsTitle"),
      value: formatNumber(count),
      subtext: count > 0 ? t("kpiApprovalsPendingHint") : t("kpiApprovalsClearHint"),
      icon: CheckmarkCircle02Icon,
      to: canListRuns ? "/agent/runs" : "/agent/chat",
      tone: count > 0 ? "warning" : "success",
    });
  }

  if (overview?.alerts24h) {
    const { failedJobs, deadLetterWebhooks, failedLogins } = overview.alerts24h;
    const totalAlerts = (failedJobs ?? 0) + (deadLetterWebhooks ?? 0) + (failedLogins ?? 0);
    const parts: string[] = [];
    if ((failedJobs ?? 0) > 0) parts.push(t("kpiFailedJobs", { count: failedJobs ?? 0 }));
    if ((deadLetterWebhooks ?? 0) > 0) {
      parts.push(t("kpiDeadLetters", { count: deadLetterWebhooks ?? 0 }));
    }
    if ((failedLogins ?? 0) > 0) parts.push(t("kpiFailedLogins", { count: failedLogins ?? 0 }));

    let targetRoute: AdminRoutePath = "/monitor/jobs";
    let targetSearch: Record<string, unknown> | undefined = { tab: "logs" };
    if ((failedJobs ?? 0) > 0 && canListJobLogs) {
      targetRoute = "/monitor/jobs";
      targetSearch = { tab: "logs" };
    } else if ((deadLetterWebhooks ?? 0) > 0 && canListWebhooks) {
      targetRoute = "/system/webhooks";
      targetSearch = { tab: "deliveries" };
    } else if ((failedLogins ?? 0) > 0 && canListLoginLogs) {
      targetRoute = "/logs/login";
      targetSearch = undefined;
    } else if (!canListJobLogs) {
      targetRoute = canListWebhooks ? "/system/webhooks" : "/logs/login";
      targetSearch = canListWebhooks ? { tab: "deliveries" } : undefined;
    }

    kpiCards.push({
      id: "alerts",
      label: t("kpiAlertsTitle"),
      value: formatNumber(totalAlerts),
      subtext: parts.length > 0 ? parts.join(" · ") : t("kpiAlertsClearHint"),
      icon: Alert02Icon,
      to: targetRoute,
      search: targetSearch,
      tone: totalAlerts > 0 ? "destructive" : "success",
    });
  }

  if (overview?.automations && kpiCards.length < 4 && canListAutomations) {
    kpiCards.push({
      id: "automations",
      label: t("kpiAutomationsTitle"),
      value: formatNumber(overview.automations.enabledCount),
      subtext: t("kpiAutomationsHint"),
      icon: WorkflowSquare03Icon,
      to: "/agent/automations",
    });
  }

  const authorizedShortcuts = QUICK_SHORTCUTS.filter((shortcut) => {
    if (shortcut.blockImpersonation && impersonated) return false;
    if (!authz) return false;
    return authz.isSuperAdmin || authz.permissions.includes(shortcut.permission);
  }).slice(0, 6);

  return (
    <div className="mx-auto flex w-full flex-col gap-6 py-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar>
            <AvatarFallback className="bg-primary/10 font-semibold text-primary">
              {getUserInitials(session.name, session.email)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
              {t("greeting", { name: session.name })}
            </h1>
            <p className="truncate text-xs text-muted-foreground">{t("subtitle")}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {canChat ? (
            <Link className={cn(buttonVariants({ size: "sm" }))} to="/agent/chat">
              <HugeiconsIcon
                aria-hidden
                className="size-3.5"
                icon={AiSparklesIcon}
                strokeWidth={2}
              />
              {t("startAiChat")}
            </Link>
          ) : null}
          {authz?.isSuperAdmin && !impersonated ? (
            <a
              className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
              href="/reference"
              rel="noreferrer"
              target="_blank"
            >
              {t("apiDocs")}
              <HugeiconsIcon
                aria-hidden
                className="size-3.5"
                icon={ArrowUpRight01Icon}
                strokeWidth={2}
              />
            </a>
          ) : null}
        </div>
      </header>

      {authz?.isSuperAdmin && !impersonated && <SetupGuide email={session.email} />}

      {overviewQuery.isError ? (
        <QueryErrorAlert
          message={t("overviewLoadFailed")}
          onRetry={() => void overviewQuery.refetch()}
        />
      ) : null}

      {overviewQuery.isPending && expectedKpiCount > 0 ? (
        <section
          aria-label={t("kpiSectionLabel")}
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          {Array.from({ length: Math.min(4, expectedKpiCount) }, (_, index) => (
            <Skeleton className="h-28 rounded-xl" key={index} />
          ))}
        </section>
      ) : kpiCards.length > 0 ? (
        <section
          aria-label={t("kpiSectionLabel")}
          className={cn(
            "grid gap-4 sm:grid-cols-2",
            kpiCards.length >= 4
              ? "lg:grid-cols-4"
              : kpiCards.length === 3
                ? "lg:grid-cols-3"
                : "lg:grid-cols-2",
          )}
        >
          {kpiCards.map((card) => (
            <Link
              className="group flex flex-col justify-between gap-3 rounded-xl border bg-card p-4 shadow-xs transition-colors hover:border-primary/40 hover:bg-muted/20"
              key={card.id}
              search={card.search as never}
              to={card.to}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">{card.label}</span>
                <span
                  aria-hidden
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-lg",
                    card.tone === "destructive"
                      ? "bg-destructive/10 text-destructive"
                      : card.tone === "warning"
                        ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                        : card.tone === "success"
                          ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : "bg-primary/8 text-primary",
                  )}
                >
                  <HugeiconsIcon className="size-4" icon={card.icon} strokeWidth={2} />
                </span>
              </div>
              <div className="space-y-1">
                <div
                  className={cn(
                    "text-2xl font-semibold tracking-tight tabular-nums",
                    card.tone === "destructive"
                      ? "text-destructive"
                      : card.tone === "warning"
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-foreground",
                  )}
                >
                  {card.value}
                </div>
                <p className="truncate text-xs text-muted-foreground">{card.subtext}</p>
              </div>
            </Link>
          ))}
        </section>
      ) : null}

      <div className="grid items-start gap-6 xl:grid-cols-12">
        <div className="flex min-w-0 flex-col gap-6 xl:col-span-8">
          {hasTrendPermission && (overviewQuery.isPending || (overview?.trend.length ?? 0) > 0) ? (
            <ActivityTrendCard
              days={days}
              loading={overviewQuery.isPending}
              onDaysChange={setDays}
              trend={overview?.trend ?? []}
            />
          ) : null}

          <UnreadSummaryCard readOnly={impersonated} />
        </div>

        <div className="flex min-w-0 flex-col gap-5 xl:col-span-4">
          {overview?.recentAudits !== null && overview?.recentAudits !== undefined ? (
            <section className="rounded-xl border bg-card p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  {t("recentAuditsTitle")}
                </h2>
                <Link
                  className="inline-flex items-center gap-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-primary"
                  to="/logs/audit"
                >
                  {t("viewAll")}
                  <HugeiconsIcon
                    aria-hidden
                    className="size-3.5"
                    icon={ArrowRight01Icon}
                    strokeWidth={2}
                  />
                </Link>
              </div>
              {overview.recentAudits.length === 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">{t("recentAuditsEmpty")}</p>
              ) : (
                <ul className="mt-3 divide-y divide-border/70">
                  {overview.recentAudits.map((item) => (
                    <li
                      className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                      key={item.id}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="truncate font-mono text-xs font-medium text-foreground">
                          {item.action}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span>{item.actorName ?? item.username ?? t("systemActor")}</span>
                          <span aria-hidden>·</span>
                          <span className="tabular-nums">{formatDateTime(item.createdAt)}</span>
                        </div>
                      </div>
                      <DictBadge
                        variant={
                          item.statusCode >= 400
                            ? "destructive"
                            : item.statusCode >= 300
                              ? "warning"
                              : "secondary"
                        }
                      >
                        {item.statusCode}
                      </DictBadge>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : overview?.recentThreads !== null && overview?.recentThreads !== undefined ? (
            <section className="rounded-xl border bg-card p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight text-foreground">
                  {t("recentThreadsTitle")}
                </h2>
                <Link
                  className="inline-flex items-center gap-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-primary"
                  to="/agent/chat"
                >
                  {t("viewAll")}
                  <HugeiconsIcon
                    aria-hidden
                    className="size-3.5"
                    icon={ArrowRight01Icon}
                    strokeWidth={2}
                  />
                </Link>
              </div>
              {overview.recentThreads.length === 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">{t("recentThreadsEmpty")}</p>
              ) : (
                <ul className="mt-3 divide-y divide-border/70">
                  {overview.recentThreads.map((thread) => (
                    <li className="py-2.5 first:pt-0 last:pb-0" key={thread.id}>
                      <Link
                        className="group flex items-center justify-between gap-2"
                        to="/agent/chat"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="truncate text-xs font-medium text-foreground group-hover:text-primary">
                            {thread.title || t("untitledThread")}
                          </div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            {formatDateTime(thread.updatedAt)}
                          </div>
                        </div>
                        <HugeiconsIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                          icon={ArrowRight01Icon}
                          strokeWidth={2}
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {authorizedShortcuts.length > 0 ? (
            <section className="rounded-xl border bg-card p-5 shadow-xs">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">
                {t("quickAccessTitle")}
              </h2>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {authorizedShortcuts.map((shortcut) => (
                  <Link
                    className="flex items-center gap-2 rounded-lg border bg-muted/20 px-3 py-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-muted/40"
                    key={shortcut.id}
                    to={shortcut.to}
                  >
                    <HugeiconsIcon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                      icon={shortcut.icon}
                      strokeWidth={1.8}
                    />
                    <span className="truncate">{tPerms(shortcut.labelKey)}</span>
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function SetupGuide({ email }: { email: string | null }) {
  const t = useTranslations("workbench");
  const roles = $api.useQuery("get", "/api/roles", {
    params: { query: { pageSize: 2, status: "active" } },
  });
  const config = $api.useQuery("get", "/api/auth-config");
  const chat = useAgentCapabilitiesQuery();
  const needRole =
    roles.data && !roles.data.items.some((role) => role.code !== SUPER_ADMIN_ROLE_CODE);
  const needMail = config.data && !config.data.mailConfigured;
  const needEmail = !email || email === "admin@example.com";
  if (!needRole && !needMail && !needEmail && !chat.isError && chat.data?.chatReady !== false)
    return null;
  return (
    <section className="space-y-3 rounded-xl border bg-card p-5 text-sm shadow-xs">
      <h2 className="font-semibold">{t("setupTitle")}</h2>
      {needRole && (
        <p>
          <Link className="text-primary underline underline-offset-4" to="/system/roles">
            {t("setupRole")}
          </Link>
        </p>
      )}
      {needEmail && (
        <p>
          <Link className="text-primary underline underline-offset-4" to="/system/users">
            {t("setupEmail")}
          </Link>
        </p>
      )}
      {needMail && <p className="text-muted-foreground">{t("setupMail")}</p>}
      <ChatSetup data={chat.data} failed={chat.isError} />
    </section>
  );
}
