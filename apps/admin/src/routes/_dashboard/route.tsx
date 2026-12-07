import { Menu01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet";
import { toast } from "@workspace/ui/components/toast";
import { useEffect, useMemo, useState } from "react";

import { CommandMenu } from "../../components/command-menu";
import { HeaderExportCenter } from "../../components/header-export-center";
import { HeaderNoticeBell } from "../../components/header-notice-bell";
import { RealtimeProvider } from "../../components/realtime-provider";
import { UserMenu } from "../../components/user-menu";
import { useApiAction } from "../../lib/api-action";
import { adminAuth } from "../../lib/auth-bootstrap";
import { authClient } from "../../lib/auth-client";
import { AuthzProvider, useAuthz } from "../../lib/authz";
import { ADMIN_MENU_TREE, type AdminMenuItem, filterMenuTree } from "../../lib/menu";

export const Route = createFileRoute("/_dashboard")({
  beforeLoad: async ({ location }) => {
    const decision = await adminAuth.loadSessionAndAuthz(location.href);
    if (!decision.allowed) {
      throw redirect({
        to: decision.redirectTo,
        search: decision.search,
      });
    }

    return {
      session: decision.session,
      authz: decision.authz,
    };
  },
  component: DashboardLayoutWrapper,
});

function DashboardLayoutWrapper() {
  const { authz } = Route.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();

  return (
    <AuthzProvider
      initialAuthz={authz}
      onUnauthenticated={() => {
        queryClient.clear();
        void router.invalidate();
      }}
    >
      <DashboardShell />
    </AuthzProvider>
  );
}

function SidebarNav({
  items,
  onNavigate,
}: {
  items: readonly AdminMenuItem[];
  onNavigate?: () => void;
}) {
  const location = useLocation();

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
      <Link
        className={
          isActive
            ? "flex items-center gap-2.5 rounded-lg bg-primary/10 px-3 py-2 text-sm font-medium text-primary transition-colors"
            : "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        }
        key={item.id}
        onClick={onNavigate}
        to={item.to}
      >
        {item.icon ? (
          <HugeiconsIcon aria-hidden className="size-4 shrink-0" icon={item.icon} strokeWidth={2} />
        ) : null}
        <span className="truncate">{item.label}</span>
      </Link>
    );
  };

  return (
    <nav aria-label="后台导航" className="space-y-1 p-3">
      {items.map(renderItem)}
    </nav>
  );
}

function MobileNavigation({ items }: { items: readonly AdminMenuItem[] }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 48rem)");
    // 切到桌面导航时释放抽屉的焦点限制。
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  return (
    <Sheet onOpenChange={setOpen} open={open}>
      <SheetTrigger
        render={
          <Button aria-label="打开导航菜单" className="md:hidden" size="icon-sm" variant="ghost" />
        }
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Menu01Icon} strokeWidth={2} />
      </SheetTrigger>
      <SheetContent side="left">
        <SheetHeader className="h-14 shrink-0 justify-center border-b px-4 py-0">
          <SheetTitle>导航菜单</SheetTitle>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          <SidebarNav items={items} onNavigate={() => setOpen(false)} />
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

function DashboardShell() {
  const { session } = Route.useRouteContext();
  const authz = useAuthz();
  const router = useRouter();
  const queryClient = useQueryClient();

  const [signingOut, setSigningOut] = useState(false);
  const stopImpersonationAction = useApiAction();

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
    await stopImpersonationAction.run((api) => api.POST("/api/sessions/stop-impersonating"), {
      fallbackError: "结束模拟登录失败",
      successMessage: "已结束模拟登录，恢复原用户会话",
      onSuccess: async () => {
        queryClient.clear();
        await router.invalidate();
      },
    });
  };

  const displayTarget = session.username ? `${session.name} (@${session.username})` : session.name;

  return (
    <div className="flex h-dvh flex-col bg-background">
      <RealtimeProvider key={session.sessionId} sessionId={session.sessionId} />
      {session.impersonatedBy ? (
        <div
          className="shrink-0 border-b-2 border-amber-700 bg-amber-500 px-4 py-2.5 text-amber-950 shadow-xs"
          role="alert"
        >
          <div className="mx-auto flex w-full flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold">
              当前处于模拟登录（Impersonation）模式：正在以「{displayTarget}」身份操作（原操作者
              ID：<code>{session.impersonatedBy}</code>）
            </div>
            <Button
              className="border-amber-900 bg-amber-950 text-amber-50 hover:bg-amber-900"
              disabled={stopImpersonationAction.pending}
              onClick={() => {
                void handleStopImpersonating();
              }}
              size="sm"
              variant="outline"
            >
              {stopImpersonationAction.pending ? "正在恢复..." : "结束模拟"}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-60 shrink-0 flex-col border-r bg-card md:flex">
          <div className="flex h-14 shrink-0 items-center border-b px-4">
            <span className="text-sm font-semibold tracking-tight">TanStack Admin</span>
          </div>
          <ScrollArea className="min-h-0 flex-1">
            <SidebarNav items={visibleMenus} />
          </ScrollArea>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="h-14 shrink-0 border-b bg-card px-4 sm:px-6">
            <div className="mx-auto flex h-full w-full items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                <MobileNavigation items={visibleMenus} />
                <span className="truncate text-sm font-semibold tracking-tight md:hidden">
                  TanStack Admin
                </span>
                <CommandMenu />
              </div>

              <div className="flex shrink-0 items-center gap-2 sm:gap-3">
                <HeaderExportCenter />
                <HeaderNoticeBell />
                <UserMenu
                  departmentName={authz?.deptName ?? null}
                  email={session.email}
                  name={session.name}
                  onSignOut={handleSignOut}
                  roleLabel={
                    authz?.isSuperAdmin ? "超级管理员" : authz?.roleCodes.join("、") || "无有效角色"
                  }
                  signingOut={signingOut}
                  userId={session.userId}
                />
              </div>
            </div>
          </header>

          {/* 让选择器的隐藏表单字段随内容视口定位，避免撑开文档。 */}
          <ScrollArea
            className="min-h-0 flex-1"
            viewportRender={
              <main
                className="relative overscroll-contain"
                data-scroll-restoration-id="admin-content"
              />
            }
          >
            <div className="overflow-x-clip px-4 sm:px-6">
              <Outlet />
            </div>
          </ScrollArea>
        </div>
      </div>
    </div>
  );
}
