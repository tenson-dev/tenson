import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect, useLocation, useRouter } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { CommandMenu } from "../../components/command-menu";
import { apiFetchClient } from "../../lib/api";
import { authClient } from "../../lib/auth-client";
import { evaluateProtectedRoute } from "../../lib/auth-guard";
import { type AuthzMe, AuthzProvider, fetchCurrentAuthz, useAuthz } from "../../lib/authz";
import { ADMIN_MENU_TREE, type AdminMenuItem, filterMenuTree } from "../../lib/menu";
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

    const authz: AuthzMe = (await fetchCurrentAuthz()) ?? {
      userId: decision.session.userId,
      deptId: decision.session.deptId,
      deptPath: null,
      deptName: null,
      isSuperAdmin: false,
      roleCodes: [],
      permissions: [],
      dataScopes: [],
    };

    return {
      session: decision.session,
      authz,
    };
  },
  component: DashboardLayoutWrapper,
});

function DashboardLayoutWrapper() {
  const { authz } = Route.useRouteContext();
  return (
    <AuthzProvider initialAuthz={authz}>
      <DashboardShell />
    </AuthzProvider>
  );
}

function SidebarNav({ items }: { items: readonly AdminMenuItem[] }) {
  const location = useLocation();
  const router = useRouter();

  const renderItem = (item: AdminMenuItem) => {
    if (item.children && item.children.length > 0) {
      return (
        <div className="space-y-1" key={item.id}>
          <div className="px-3 pt-3 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            {item.label}
          </div>
          <div className="space-y-0.5">{item.children.map(renderItem)}</div>
        </div>
      );
    }

    if (!item.to) return null;
    const isActive =
      item.to === "/"
        ? location.pathname === "/"
        : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);

    return (
      <a
        className={
          isActive
            ? "flex items-center rounded-lg bg-primary/10 px-3 py-2 text-sm font-medium text-primary transition-colors"
            : "flex items-center rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        }
        href={item.to}
        key={item.id}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          void router.navigate({ href: item.to! });
        }}
      >
        {item.label}
      </a>
    );
  };

  return <nav className="space-y-1 p-3">{items.map(renderItem)}</nav>;
}

function DashboardShell() {
  const { session } = Route.useRouteContext();
  const authz = useAuthz();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [signingOut, setSigningOut] = useState(false);
  const [stoppingImpersonation, setStoppingImpersonation] = useState(false);

  const visibleMenus = useMemo(() => filterMenuTree(ADMIN_MENU_TREE, authz), [authz]);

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
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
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

      <div className="flex flex-1">
        <aside className="hidden w-60 shrink-0 border-r bg-card md:flex md:flex-col">
          <div className="flex h-14 items-center border-b px-4">
            <span className="text-sm font-semibold tracking-tight">TanStack Admin</span>
          </div>
          <div className="flex-1 overflow-y-auto">
            <SidebarNav items={visibleMenus} />
          </div>
          <div className="border-t p-3 text-xs text-muted-foreground">
            {authz?.deptName ? <div>部门：{authz.deptName}</div> : null}
            <div>
              角色：
              {authz?.isSuperAdmin ? "超级管理员" : authz?.roleCodes.join("、") || "无有效角色"}
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="border-b bg-card">
            <div className="flex h-14 items-center justify-between gap-4 px-6">
              <div className="flex items-center gap-3">
                <span className="text-sm font-semibold tracking-tight md:hidden">
                  TanStack Admin
                </span>
                <CommandMenu />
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

          <main className="flex-1 overflow-x-hidden">
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}
