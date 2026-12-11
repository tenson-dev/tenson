import { Menu01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet, redirect, useRouter } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet";
import { useIsMobile } from "@workspace/ui/hooks/use-mobile";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { CommandMenu } from "../../components/command-menu";
import { HeaderExportCenter } from "../../components/header-export-center";
import { HeaderNoticeBell } from "../../components/header-notice-bell";
import { RealtimeProvider } from "../../components/realtime-provider";
import { UserMenu } from "../../components/user-menu";
import { useAdminPreferences } from "../../i18n/preferences-provider";
import { useApiAction } from "../../lib/api-action";
import { evaluateProtectedRoute } from "../../lib/auth-bootstrap";
import { AuthzProvider, useAuthz } from "../../lib/authz";
import { type AdminMenuItem, buildAdminMenuTree, filterMenuTree } from "../../lib/menu";

export const Route = createFileRoute("/_dashboard")({
  beforeLoad: ({ context, location }) => {
    const decision = evaluateProtectedRoute(context.bootstrap, location.href);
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
  const t = useTranslations("shell");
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

    return (
      <Link
        activeOptions={{ exact: item.to === "/" }}
        activeProps={{
          className:
            "flex items-center gap-2.5 rounded-lg bg-primary/10 px-3 py-2 text-sm font-medium text-primary transition-colors",
        }}
        inactiveProps={{
          className:
            "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        }}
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
    <nav aria-label={t("navigation")} className="space-y-1 p-3">
      {items.map(renderItem)}
    </nav>
  );
}

function MobileNavigation({ items }: { items: readonly AdminMenuItem[] }) {
  const t = useTranslations("shell");
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);

  return (
    <Sheet onOpenChange={setOpen} open={isMobile && open}>
      <SheetTrigger
        render={
          <Button aria-label={t("openNav")} className="md:hidden" size="icon-sm" variant="ghost" />
        }
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Menu01Icon} strokeWidth={2} />
      </SheetTrigger>
      <SheetContent side="left">
        <SheetHeader className="h-14 shrink-0 justify-center border-b px-4 py-0">
          <SheetTitle>{t("navTitle")}</SheetTitle>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          <SidebarNav items={items} onNavigate={() => setOpen(false)} />
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

function DashboardShell() {
  const t = useTranslations("shell");
  const { session, publicSettings } = Route.useRouteContext();
  const authz = useAuthz();
  const router = useRouter();
  const queryClient = useQueryClient();

  const signOutAction = useApiAction();
  const stopImpersonationAction = useApiAction();

  const { messages } = useAdminPreferences();
  const menuTree = useMemo(() => buildAdminMenuTree(messages), [messages]);
  const visibleMenus = useMemo(() => filterMenuTree(menuTree, authz), [authz, menuTree]);

  const handleSignOut = async () => {
    await signOutAction.run((api) => api.POST("/api/auth/sign-out"), {
      fallbackError: t("signOutFailed"),
      networkError: t("signOutFailed"),
      successMessage: t("signedOut"),
      onSuccess: async () => {
        queryClient.clear();
        await router.navigate({ to: "/login", replace: true });
      },
    });
  };

  const handleStopImpersonating = async () => {
    await stopImpersonationAction.run((api) => api.POST("/api/sessions/stop-impersonating"), {
      fallbackError: t("stopImpersonationFailed"),
      successMessage: t("stoppedImpersonation"),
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
              {t.rich("impersonationNotice", {
                target: displayTarget,
                operatorId: session.impersonatedBy,
                operator: (chunks) => <code>{chunks}</code>,
              })}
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
              {stopImpersonationAction.pending ? t("restoring") : t("stopImpersonation")}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-60 shrink-0 flex-col border-r bg-card md:flex">
          <div className="flex h-14 shrink-0 items-center border-b px-4">
            <span
              className="truncate text-sm font-semibold tracking-tight"
              title={publicSettings.siteName}
            >
              {publicSettings.siteName}
            </span>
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
                <span
                  className="truncate text-sm font-semibold tracking-tight md:hidden"
                  title={publicSettings.siteName}
                >
                  {publicSettings.siteName}
                </span>
                <CommandMenu menuTree={menuTree} />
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
                    authz?.isSuperAdmin
                      ? t("superAdmin")
                      : authz?.roleCodes.join(t("roleSeparator")) || t("noRole")
                  }
                  signingOut={signOutAction.pending}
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
