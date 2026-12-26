import { ArrowRight01Icon, ArrowUpRight01Icon, RefreshIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Avatar, AvatarFallback } from "@tenson/ui/components/avatar";
import { Button, buttonVariants } from "@tenson/ui/components/button";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { toast } from "@tenson/ui/components/toast";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import { ChatSetup } from "../../components/agent/chat/chat-setup";
import { useAgentCapabilitiesQuery } from "../../components/agent/shared/capabilities";
import { Can } from "../../components/auth/can";
import { QueryErrorAlert } from "../../components/feedback/query-error-alert";
import { getUserInitials } from "../../components/layout/user-menu";
import { NoticeInboxCard } from "../../components/workbench/notice-inbox-card";
import { getAdminDocumentTitle } from "../../i18n/document-title";
import { ApiHttpError } from "../../lib/api/api-error";
import { $api } from "../../lib/api/client";
import { useAuthz } from "../../lib/auth/authz";
import { useAdminDateTime } from "../../lib/i18n/date";

type HealthResponse = ApiComponents["schemas"]["HealthResponse"];

export const Route = createFileRoute("/_dashboard/")({
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "shell.dashboard") }],
  }),
  component: DashboardHomePage,
});

function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<HealthResponse>;
  return (
    (candidate.status === "ok" ||
      candidate.status === "degraded" ||
      candidate.status === "draining") &&
    typeof candidate.timestamp === "string" &&
    typeof candidate.checks?.database?.ok === "boolean" &&
    typeof candidate.checks?.redis?.ok === "boolean" &&
    typeof candidate.checks?.objectStorage?.ok === "boolean"
  );
}

function readHealthFailure(error: unknown) {
  // The health endpoint returns dependency results for degraded and draining responses.
  return error instanceof ApiHttpError && isHealthResponse(error.body) ? error.body : undefined;
}

function StatusBadge({ ok }: { ok: boolean }) {
  const t = useTranslations("workbench");
  return (
    <DictBadge variant={ok ? "success" : "destructive"}>{ok ? t("ok") : t("degraded")}</DictBadge>
  );
}

function HealthProbeRow({
  name,
  ok,
  latencyLabel,
}: {
  name: string;
  ok: boolean;
  latencyLabel: string;
}) {
  const t = useTranslations("workbench");
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className={cn("size-2 shrink-0 rounded-full", ok ? "bg-emerald-500" : "bg-destructive")}
        />
        <span className="truncate text-sm font-medium text-foreground">{name}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2.5 text-xs tabular-nums">
        <span className="text-muted-foreground">{latencyLabel}</span>
        <span
          className={cn(
            "font-medium",
            ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive",
          )}
        >
          {ok ? t("ok") : t("degraded")}
        </span>
      </div>
    </div>
  );
}

function DashboardHomePage() {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("workbench");
  const tShell = useTranslations("shell");
  const { session } = Route.useRouteContext();
  const authz = useAuthz();
  const healthQuery = $api.useQuery("get", "/readyz");

  const handleRefresh = async () => {
    const result = await healthQuery.refetch();
    if (result.isSuccess && result.data?.status === "ok") {
      toast.success(t("checkPassed"));
    } else if (readHealthFailure(result.error)) {
      toast.error(t("checkDegraded"));
    } else {
      toast.error(t("checkFailed"));
    }
  };

  // 刷新失败时查询仍保留上一次成功数据，不能用它报告当前服务健康。
  const health = healthQuery.isError ? readHealthFailure(healthQuery.error) : healthQuery.data;

  const departmentLabel =
    authz?.deptName ?? (session.deptId != null ? String(session.deptId) : t("unassigned"));
  const permissionSummary = authz?.isSuperAdmin
    ? t("allPermissions")
    : t("permissionTotal", { count: authz?.permissions.length ?? 0 });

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
            {session.email ? (
              <p className="truncate text-xs text-muted-foreground">{session.email}</p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Link className={cn(buttonVariants({ size: "sm", variant: "outline" }))} to="/account">
            {tShell("account")}
          </Link>
          {authz?.isSuperAdmin && !session.impersonatedBy ? (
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

      {authz?.isSuperAdmin && !session.impersonatedBy && <SetupGuide email={session.email} />}
      <div className="grid items-start gap-6 xl:grid-cols-12">
        <div className="min-w-0 xl:col-span-8">
          <NoticeInboxCard />
        </div>

        <div className="flex min-w-0 flex-col gap-5 xl:col-span-4">
          <section className="rounded-xl border bg-card p-5 shadow-xs">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              {t("sessionTitle")}
            </h2>
            <dl className="mt-3 divide-y divide-border/70 text-sm">
              <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
                <dt className="shrink-0 text-xs text-muted-foreground">{t("username")}</dt>
                <dd className="truncate font-medium text-foreground">@{session.username}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-2.5">
                <dt className="shrink-0 text-xs text-muted-foreground">{t("department")}</dt>
                <dd className="truncate font-medium text-foreground">{departmentLabel}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-2.5">
                <dt className="shrink-0 text-xs text-muted-foreground">{t("permissionCount")}</dt>
                <dd className="truncate font-medium text-foreground tabular-nums">
                  {permissionSummary}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-2.5 last:pb-0">
                <dt className="shrink-0 text-xs text-muted-foreground">{t("sessionMode")}</dt>
                <dd>
                  <DictBadge variant={session.impersonatedBy ? "warning" : "secondary"}>
                    {session.impersonatedBy ? t("impersonating") : t("standardSession")}
                  </DictBadge>
                </dd>
              </div>
            </dl>
          </section>

          <section className="rounded-xl border bg-card p-5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">
                  {t("healthTitle")}
                </h2>
                {health ? <StatusBadge ok={health.status === "ok"} /> : null}
              </div>
              <Button
                className="shrink-0"
                disabled={healthQuery.isFetching}
                onClick={() => {
                  void handleRefresh();
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                <HugeiconsIcon
                  aria-hidden
                  className={cn("size-3", healthQuery.isFetching && "animate-spin")}
                  icon={RefreshIcon}
                  strokeWidth={2}
                />
                {healthQuery.isFetching ? t("checking") : t("refreshCheck")}
              </Button>
            </div>

            <div className="mt-3">
              {healthQuery.isPending ? (
                <div className="space-y-2.5">
                  <Skeleton className="h-8 w-full rounded-lg" />
                  <Skeleton className="h-8 w-full rounded-lg" />
                  <Skeleton className="h-8 w-full rounded-lg" />
                </div>
              ) : health ? (
                <div className="divide-y divide-border/70">
                  <HealthProbeRow
                    latencyLabel={t("latency", { ms: health.checks.database.latencyMs })}
                    name={t("database")}
                    ok={health.checks.database.ok}
                  />
                  <HealthProbeRow
                    latencyLabel={t("latency", { ms: health.checks.redis.latencyMs })}
                    name={t("cache")}
                    ok={health.checks.redis.ok}
                  />
                  <HealthProbeRow
                    latencyLabel={t("latency", { ms: health.checks.objectStorage.latencyMs })}
                    name={t("objectStorage")}
                    ok={health.checks.objectStorage.ok}
                  />
                </div>
              ) : (
                <QueryErrorAlert
                  className="px-3 py-2.5 text-sm"
                  message={t("healthUnavailable")}
                  onRetry={() => {
                    void handleRefresh();
                  }}
                />
              )}
            </div>

            {health ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3 text-xs text-muted-foreground">
                <span className="tabular-nums">
                  {t("checkedAt", { date: formatDateTime(health.timestamp) })}
                </span>
                <Can permission={PERMISSIONS.MONITOR_SERVER_VIEW}>
                  <Link
                    className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground transition-colors hover:text-primary"
                    to="/monitor/server"
                  >
                    {t("serverMonitor")}
                    <HugeiconsIcon
                      aria-hidden
                      className="size-3.5"
                      icon={ArrowRight01Icon}
                      strokeWidth={2}
                    />
                  </Link>
                </Can>
              </div>
            ) : null}
          </section>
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
