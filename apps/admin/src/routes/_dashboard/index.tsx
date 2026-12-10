import { createFileRoute } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";
import { useTranslations } from "use-intl";

import { NoticeInboxCard } from "../../components/workbench/notice-inbox-card";
import { createAdminTranslator } from "../../i18n/messages";
import { $api } from "../../lib/api";
import { useAuthz } from "../../lib/authz";
import { useAdminDateTime } from "../../lib/date";

type HealthResponse = ApiComponents["schemas"]["HealthResponse"];

export const Route = createFileRoute("/_dashboard/")({
  head: ({ match }) => ({
    meta: [{ title: createAdminTranslator(match.context.regional)("shell.dashboard") }],
  }),
  component: DashboardHomePage,
});

function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<HealthResponse>;
  return (
    (candidate.status === "ok" || candidate.status === "degraded") &&
    typeof candidate.timestamp === "string" &&
    typeof candidate.checks?.database?.ok === "boolean" &&
    typeof candidate.checks?.redis?.ok === "boolean"
  );
}

function StatusBadge({ ok }: { ok: boolean }) {
  const t = useTranslations("workbench");
  return (
    <DictBadge variant={ok ? "success" : "destructive"}>{ok ? t("ok") : t("degraded")}</DictBadge>
  );
}

function DashboardHomePage() {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("workbench");
  const { session } = Route.useRouteContext();
  const authz = useAuthz();
  const healthQuery = $api.useQuery("get", "/api/health");

  const handleRefresh = async () => {
    const result = await healthQuery.refetch();
    if (result.isSuccess && result.data?.status === "ok") {
      toast.success(t("checkPassed"));
    } else if (isHealthResponse(result.error)) {
      toast.error(t("checkDegraded"));
    } else {
      toast.error(t("checkFailed"));
    }
  };

  const health: HealthResponse | undefined =
    healthQuery.data ?? (isHealthResponse(healthQuery.error) ? healthQuery.error : undefined);

  return (
    <div className="mx-auto flex w-full flex-col gap-6 py-6">
      <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold tracking-tight">{t("sessionTitle")}</h1>
          <p className="text-xs text-muted-foreground">{t("sessionDescription")}</p>
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">{t("username")}</dt>
            <dd className="mt-1 font-medium">{session.username ?? "-"}</dd>
          </div>
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">{t("department")}</dt>
            <dd className="mt-1 font-medium">
              {authz?.deptName ?? session.deptId ?? t("unassigned")}
            </dd>
          </div>
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">{t("permissionCount")}</dt>
            <dd className="mt-1 font-medium">
              {authz?.isSuperAdmin
                ? t("allPermissions")
                : t("permissionTotal", { count: authz?.permissions.length ?? 0 })}
            </dd>
          </div>
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">{t("sessionMode")}</dt>
            <dd className="mt-1 font-medium">
              {session.impersonatedBy ? t("impersonating") : t("standardSession")}
            </dd>
          </div>
        </dl>
      </section>

      <NoticeInboxCard />

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-medium">{t("healthTitle")}</h2>
            <p className="text-xs text-muted-foreground">{t("healthDescription")}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              disabled={healthQuery.isFetching}
              onClick={() => {
                void handleRefresh();
              }}
              size="sm"
              variant="outline"
            >
              {healthQuery.isFetching ? t("checking") : t("refreshCheck")}
            </Button>
            <a
              className="inline-flex h-8 items-center rounded-full border border-border px-3 text-xs font-medium transition-colors hover:bg-muted"
              href="/reference"
              rel="noreferrer"
              target="_blank"
            >
              {t("apiDocs")}
            </a>
          </div>
        </div>

        {healthQuery.isPending ? (
          <p className="text-sm text-muted-foreground">{t("connecting")}</p>
        ) : health ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg border p-3 text-sm">
              <span>{t("overall")}</span>
              <StatusBadge ok={health.status === "ok"} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <div>
                  <div className="font-medium">{t("database")}</div>
                  <div className="text-xs text-muted-foreground">
                    {t("latency", { ms: health.checks.database.latencyMs })}
                  </div>
                </div>
                <StatusBadge ok={health.checks.database.ok} />
              </div>
              <div className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <div>
                  <div className="font-medium">{t("cache")}</div>
                  <div className="text-xs text-muted-foreground">
                    {t("latency", { ms: health.checks.redis.latencyMs })}
                  </div>
                </div>
                <StatusBadge ok={health.checks.redis.ok} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("checkedAt", { date: formatDateTime(health.timestamp) })}
            </p>
          </div>
        ) : (
          <p className="text-sm text-destructive">{t("healthUnavailable")}</p>
        )}
      </section>
    </div>
  );
}
