import { createFileRoute } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { Button } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";

import { NoticeInboxCard } from "../../components/workbench/notice-inbox-card";
import { $api } from "../../lib/api";
import { useAuthz } from "../../lib/authz";
import { formatDateTime } from "../../lib/date";

type HealthResponse = ApiComponents["schemas"]["HealthResponse"];

export const Route = createFileRoute("/_dashboard/")({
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
  return (
    <span
      className={
        ok
          ? "inline-flex items-center rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-700"
          : "inline-flex items-center rounded-full bg-red-500/15 px-2.5 py-0.5 text-xs font-medium text-red-700"
      }
    >
      {ok ? "正常" : "异常"}
    </span>
  );
}

function DashboardHomePage() {
  const { session } = Route.useRouteContext();
  const authz = useAuthz();
  const healthQuery = $api.useQuery("get", "/api/health");

  const handleRefresh = async () => {
    const result = await healthQuery.refetch();
    if (result.isSuccess && result.data?.status === "ok") {
      toast.success("后端健康检查通过");
    } else if (isHealthResponse(result.error)) {
      toast.error("后端处于降级状态，请检查 PostgreSQL 或 Redis");
    } else {
      toast.error("无法连接 /api/health");
    }
  };

  const health: HealthResponse | undefined =
    healthQuery.data ?? (isHealthResponse(healthQuery.error) ? healthQuery.error : undefined);

  return (
    <div className="mx-auto flex w-full flex-col gap-6 py-6">
      <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold tracking-tight">当前会话与权限快照</h1>
          <p className="text-xs text-muted-foreground">
            身份会话与授权快照解耦托管在 Redis，权限变更无需重新登录即刻生效。
          </p>
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">用户名</dt>
            <dd className="mt-1 font-medium">{session.username ?? "-"}</dd>
          </div>
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">所属部门</dt>
            <dd className="mt-1 font-medium">{authz?.deptName ?? session.deptId ?? "未分配"}</dd>
          </div>
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">有效权限数</dt>
            <dd className="mt-1 font-medium">
              {authz?.isSuperAdmin
                ? "全部权限（超级管理员）"
                : `${authz?.permissions.length ?? 0} 项`}
            </dd>
          </div>
          <div className="rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">会话模式</dt>
            <dd className="mt-1 font-medium">
              {session.impersonatedBy ? "模拟登录态" : "常规会话"}
            </dd>
          </div>
        </dl>
      </section>

      <NoticeInboxCard />

      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-medium">同域 API 健康状态</h2>
            <p className="text-xs text-muted-foreground">
              请求路径：<code>/api/health</code>
            </p>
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
              {healthQuery.isFetching ? "检测中..." : "刷新检测"}
            </Button>
            <a
              className="inline-flex h-8 items-center rounded-full border border-border px-3 text-xs font-medium transition-colors hover:bg-muted"
              href="/reference"
              rel="noreferrer"
              target="_blank"
            >
              在线接口文档
            </a>
          </div>
        </div>

        {healthQuery.isPending ? (
          <p className="text-sm text-muted-foreground">正在连接后端健康检查接口...</p>
        ) : health ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-lg border p-3 text-sm">
              <span>整体状态</span>
              <StatusBadge ok={health.status === "ok"} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <div>
                  <div className="font-medium">PostgreSQL</div>
                  <div className="text-xs text-muted-foreground">
                    延迟 {health.checks.database.latencyMs} ms
                  </div>
                </div>
                <StatusBadge ok={health.checks.database.ok} />
              </div>
              <div className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <div>
                  <div className="font-medium">Redis</div>
                  <div className="text-xs text-muted-foreground">
                    延迟 {health.checks.redis.latencyMs} ms
                  </div>
                </div>
                <StatusBadge ok={health.checks.redis.ok} />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              检测时间（本地时区）：{formatDateTime(health.timestamp)}
            </p>
          </div>
        ) : (
          <p className="text-sm text-destructive">无法连接 /api/health，请确认后端服务已启动。</p>
        )}
      </section>
    </div>
  );
}
