import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { useState } from "react";
import { toast } from "sonner";

import { apiFetchClient } from "../../lib/api";
import { authClient } from "../../lib/auth-client";
import { evaluateProtectedRoute } from "../../lib/auth-guard";
import { fetchCurrentSession } from "../../lib/session";

export const Route = createFileRoute("/_dashboard")({
  beforeLoad: async ({ location }) => {
    const session = await fetchCurrentSession();
    const decision = evaluateProtectedRoute(session, location.href);
    if (!decision.allowed) {
      throw redirect({
        to: decision.redirectTo,
        search: decision.search,
      });
    }
    return {
      session: decision.session,
    };
  },
  component: DashboardLayout,
});

function DashboardLayout() {
  const { session } = Route.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [signingOut, setSigningOut] = useState(false);
  const [stoppingImpersonation, setStoppingImpersonation] = useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const result = await authClient.signOut();
      if (result.error) {
        toast.error(result.error.message || "退出登录失败，请稍后重试");
        return;
      }
      queryClient.clear();
      toast.success("已安全退出登录");
      await router.navigate({ to: "/login", replace: true });
    } catch {
      toast.error("退出登录失败，请稍后重试");
    } finally {
      setSigningOut(false);
    }
  };

  const handleStopImpersonating = async () => {
    setStoppingImpersonation(true);
    try {
      const { response, error } = await apiFetchClient.POST("/api/sessions/stop-impersonating");
      if (!response.ok) {
        toast.error(error?.message || "结束模拟登录失败");
        return;
      }
      queryClient.clear();
      toast.success("已结束模拟登录，恢复原用户会话");
      await router.invalidate();
    } catch {
      toast.error("无法连接服务端，请稍后重试");
    } finally {
      setStoppingImpersonation(false);
    }
  };

  const displayTarget = session.username ? `${session.name} (@${session.username})` : session.name;

  return (
    <div className="flex min-h-svh flex-col bg-background">
      {session.impersonatedBy ? (
        <div
          className="border-b-2 border-amber-700 bg-amber-500 px-4 py-2.5 text-amber-950 shadow-xs"
          role="alert"
        >
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold">
              当前处于模拟登录（Impersonation）模式：正在以「{displayTarget}」身份操作（原操作者
              ID：<code>{session.impersonatedBy}</code>）
            </div>
            <Button
              className="border-amber-900 bg-amber-950 text-amber-50 hover:bg-amber-900"
              disabled={stoppingImpersonation}
              onClick={() => {
                void handleStopImpersonating();
              }}
              size="sm"
              variant="outline"
            >
              {stoppingImpersonation ? "正在恢复..." : "结束模拟"}
            </Button>
          </div>
        </div>
      ) : null}

      <header className="border-b bg-card">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-6">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold tracking-tight">TanStack Admin 管理后台</span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              已受会话守卫保护
            </span>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-right text-xs">
              <div className="font-medium text-foreground">{session.name}</div>
              <div className="text-muted-foreground">{session.username ?? session.email}</div>
            </div>
            <Button
              disabled={signingOut}
              onClick={() => {
                void handleSignOut();
              }}
              size="sm"
              variant="outline"
            >
              {signingOut ? "退出中..." : "退出登录"}
            </Button>
          </div>
        </div>
      </header>

      <div className="flex-1">
        <Outlet />
      </div>
    </div>
  );
}
