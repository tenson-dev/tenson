import { AiSparklesIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useLocation,
  useMatches,
  useRouter,
} from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@tenson/ui/components/breadcrumb";
import { Button } from "@tenson/ui/components/button";
import { Kbd } from "@tenson/ui/components/kbd";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Separator } from "@tenson/ui/components/separator";
import { SidebarProvider, SidebarTrigger, useSidebar } from "@tenson/ui/components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@tenson/ui/components/tooltip";
import { cn } from "@tenson/ui/lib/utils";
import { useShortcutHint } from "@ui-sdk/react/shortcuts";
import { Fragment, useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import {
  ScheduleLaunch,
  type ScheduleRequest,
} from "../../components/agent/automations/schedule-launch";
import { AgentPageContextProvider } from "../../components/agent/chat/page-context";
import { useConfirmLeave } from "../../components/form/unsaved-changes";
import {
  AdminSidebar,
  useSidebarCollapsed,
  useSidebarCollapsedGroups,
} from "../../components/layout/admin-sidebar";
import { CommandMenu } from "../../components/layout/command-menu";
import { HeaderExportCenter } from "../../components/layout/header-export-center";
import { HeaderNotificationCenter } from "../../components/layout/header-notification-center";
import { RealtimeProvider } from "../../components/layout/realtime-provider";
import { UserMenu } from "../../components/layout/user-menu";
import { useAdminPreferences } from "../../i18n/preferences-provider";
import { useApiAction } from "../../lib/api/api-action";
import { evaluateProtectedRoute, rejectFailedBootstrap } from "../../lib/auth/auth-bootstrap";
import { AuthzProvider, useAuthz, useHasPermission } from "../../lib/auth/authz";
import {
  type AdminMenuItem,
  buildAdminMenuTree,
  filterMenuTree,
  resolveAdminBreadcrumbs,
} from "../../lib/layout/menu";

type ProtectedDecision = ReturnType<typeof evaluateProtectedRoute>;

// Router redirects throw at runtime. Narrow the decision before exposing the route context.
function requireSession(
  decision: ProtectedDecision,
): asserts decision is Extract<ProtectedDecision, { allowed: true }> {
  if (!decision.allowed)
    redirect({ throw: true, to: decision.redirectTo, search: decision.search });
}

export const Route = createFileRoute("/_dashboard")({
  beforeLoad: ({ context, location }) => {
    rejectFailedBootstrap(context.bootstrap);
    const decision = evaluateProtectedRoute(context.bootstrap, location.href);
    requireSession(decision);
    return { session: decision.session, authz: decision.authz };
  },
  component: DashboardLayoutWrapper,
});

function DashboardLayoutWrapper() {
  const { authz, session } = Route.useRouteContext();
  return (
    <AuthzProvider key={session.sessionId} initialAuthz={authz}>
      <AgentPageContextProvider>
        <DashboardShell />
      </AgentPageContextProvider>
    </AuthzProvider>
  );
}

function HeaderBreadcrumb({ menuTree }: { menuTree: readonly AdminMenuItem[] }) {
  const t = useTranslations();
  const pathname = useLocation({ select: (location) => location.pathname });
  const matches = useMatches();

  const breadcrumbs = useMemo(
    () => resolveAdminBreadcrumbs(pathname, menuTree, matches, t),
    [matches, menuTree, pathname, t],
  );

  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap gap-1.5 sm:gap-2">
        {breadcrumbs.map((crumb, index) => {
          const isLast = index === breadcrumbs.length - 1;
          return (
            <Fragment key={crumb.id}>
              {index > 0 ? <BreadcrumbSeparator className="hidden shrink-0 sm:list-item" /> : null}
              <BreadcrumbItem className={cn("min-w-0", !isLast && "hidden sm:inline-flex")}>
                {isLast ? (
                  <BreadcrumbPage className="truncate font-medium">{crumb.label}</BreadcrumbPage>
                ) : crumb.to ? (
                  <BreadcrumbLink className="truncate" render={<Link to={crumb.to} />}>
                    {crumb.label}
                  </BreadcrumbLink>
                ) : (
                  <span className="truncate text-muted-foreground">{crumb.label}</span>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

function NavigationTrigger() {
  const t = useTranslations("shell");
  const { isMobile, open, openMobile } = useSidebar();
  const sidebarShortcutHint = useShortcutHint("mod+b");
  const sidebarToggleLabel = isMobile
    ? t("openNav")
    : open
      ? t("collapseSidebar")
      : t("expandSidebar");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <SidebarTrigger
            aria-expanded={isMobile ? openMobile : open}
            aria-keyshortcuts={sidebarShortcutHint.ariaKeyshortcuts}
            aria-label={sidebarToggleLabel}
            className="shrink-0"
          />
        }
      />
      <TooltipContent side="bottom">
        <span>{sidebarToggleLabel}</span>
        <Kbd className="bg-background/15 px-1.5 text-[10px] text-background">
          {sidebarShortcutHint.text}
        </Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

function DashboardShell() {
  const t = useTranslations("shell");
  const { session, publicSettings } = Route.useRouteContext();
  const authz = useAuthz();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { open: sidebarOpen, setOpen: setSidebarOpen } = useSidebarCollapsed();
  const { collapsedGroups, toggleGroup, expandGroup } = useSidebarCollapsedGroups();

  const signOutAction = useApiAction();
  const stopImpersonationAction = useApiAction();
  const confirmLeave = useConfirmLeave();

  const { messages } = useAdminPreferences();
  const hasChatPermission = useHasPermission(PERMISSIONS.AGENT_CHAT);
  const canUseCopilot = !session.impersonatedBy && hasChatPermission;
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const exportLink = useLocation({ select: (location) => location.hash === "exports" });
  const [request, setRequest] = useState<ScheduleRequest>();
  const copilotStorageKey = `copilot.open.${session.sessionId}`;
  const setCopilotDrawerOpen = useCallback(
    (next: boolean) => {
      setCopilotOpen(next);
      try {
        if (next) window.sessionStorage.setItem(copilotStorageKey, "1");
        else window.sessionStorage.removeItem(copilotStorageKey);
      } catch {
        // Storage is optional; the transcript lives on the server.
      }
    },
    [copilotStorageKey],
  );
  const menuTree = useMemo(() => buildAdminMenuTree(messages), [messages]);
  const visibleMenus = useMemo(() => filterMenuTree(menuTree, authz), [authz, menuTree]);

  const handleSignOut = async () => {
    if (!(await confirmLeave())) return;
    await signOutAction.run((api) => api.POST("/api/auth/sign-out"), {
      fallbackError: t("signOutFailed"),
      networkError: t("signOutFailed"),
      successMessage: t("signedOut"),
      onSuccess: async () => {
        queryClient.clear();
        await router.navigate({ to: "/login", search: {}, replace: true, ignoreBlocker: true });
      },
    });
  };

  const handleStopImpersonating = async () => {
    if (!(await confirmLeave())) return;
    await stopImpersonationAction.run((api) => api.POST("/api/sessions/stop-impersonating"), {
      fallbackError: t("stopImpersonationFailed"),
      successMessage: t("stoppedImpersonation"),
      onSuccess: async () => {
        queryClient.clear();
        await router.invalidate();
      },
    });
  };

  const displayTarget = `${session.name} (@${session.username})`;

  return (
    <ScheduleLaunch
      value={
        canUseCopilot
          ? {
              request,
              consumed: () => setRequest(undefined),
              start(text) {
                setRequest({ threadId: crypto.randomUUID(), text });
                setCopilotDrawerOpen(true);
              },
            }
          : null
      }
    >
      <SidebarProvider
        className="h-dvh min-h-0 overflow-hidden bg-background"
        onOpenChange={setSidebarOpen}
        open={sidebarOpen}
      >
        <RealtimeProvider key={session.sessionId} sessionId={session.sessionId} />
        <AdminSidebar
          collapsedGroups={collapsedGroups}
          items={visibleMenus}
          logoUrl={publicSettings.logoUrl}
          onExpandGroup={expandGroup}
          onToggleGroup={toggleGroup}
          siteName={publicSettings.siteName}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
                  data-agent-confirm={t("stopImpersonationConsequence")}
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

          <header className="h-14 shrink-0 border-b bg-card px-4 sm:px-6">
            <div className="mx-auto flex h-full w-full items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
                <NavigationTrigger />
                <Separator
                  className="hidden h-4 md:block data-vertical:self-center"
                  orientation="vertical"
                />
                <HeaderBreadcrumb menuTree={menuTree} />
              </div>

              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                <CommandMenu
                  key={session.sessionId}
                  copilotOpen={copilotOpen}
                  copilotSessionId={session.impersonatedBy ? undefined : session.sessionId}
                  menuTree={menuTree}
                  onCopilotOpenChange={setCopilotOpen}
                  onSignOut={handleSignOut}
                  signingOut={signOutAction.pending}
                />
                {canUseCopilot ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          aria-label={t("copilot.open")}
                          onClick={() => setCopilotDrawerOpen(!copilotOpen)}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        />
                      }
                    >
                      <HugeiconsIcon
                        aria-hidden
                        className="size-4"
                        icon={AiSparklesIcon}
                        strokeWidth={2}
                      />
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{t("copilot.title")}</TooltipContent>
                  </Tooltip>
                ) : null}
                <HeaderExportCenter
                  open={exportOpen || exportLink}
                  onOpenChange={(open) => {
                    setExportOpen(open);
                    if (!open && exportLink)
                      void router.navigate({ hash: "", search: true, replace: true });
                  }}
                />
                <HeaderNotificationCenter
                  readOnly={!!session.impersonatedBy}
                  approvalsEnabled={canUseCopilot}
                />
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
              {publicSettings.footerCopyright ? (
                <footer className="border-t py-3 text-center text-xs text-muted-foreground">
                  {publicSettings.footerCopyright}
                </footer>
              ) : null}
            </div>
          </ScrollArea>
        </div>
      </SidebarProvider>
    </ScheduleLaunch>
  );
}
