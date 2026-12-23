import {
  AiSparklesIcon,
  ArrowDown01Icon,
  Menu01Icon,
  SidebarLeftIcon,
} from "@hugeicons/core-free-icons";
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import { Kbd } from "@tenson/ui/components/kbd";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Separator } from "@tenson/ui/components/separator";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@tenson/ui/components/sheet";
import {
  createTooltipController,
  Tooltip,
  TooltipContent,
  type TooltipController,
  TooltipTrigger,
} from "@tenson/ui/components/tooltip";
import { useIsMobile } from "@tenson/ui/hooks/use-mobile";
import { cn } from "@tenson/ui/lib/utils";
import { useShortcut, useShortcutHint } from "@ui-sdk/react/shortcuts";
import { Fragment, useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";

import { AgentPageContextProvider } from "../../components/agent/page-context";
import { ScheduleLaunch, type ScheduleRequest } from "../../components/agent/schedule-launch";
import { BrandMark } from "../../components/brand-mark";
import { CommandMenu } from "../../components/command-menu";
import { HeaderExportCenter } from "../../components/header-export-center";
import { HeaderNoticeBell } from "../../components/header-notice-bell";
import { RealtimeProvider } from "../../components/realtime-provider";
import { useConfirmLeave } from "../../components/unsaved-changes";
import { UserMenu } from "../../components/user-menu";
import { useAdminPreferences } from "../../i18n/preferences-provider";
import { useApiAction } from "../../lib/api-action";
import { adminAuth, evaluateProtectedRoute, rejectFailedBootstrap } from "../../lib/auth-bootstrap";
import { AuthzProvider, useAuthz, useHasPermission } from "../../lib/authz";
import {
  type AdminMenuItem,
  buildAdminMenuTree,
  filterMenuTree,
  resolveAdminBreadcrumbs,
} from "../../lib/menu";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "admin.sidebar.collapsed";
const SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY = "admin.sidebar.collapsedGroups";
const EMPTY_COLLAPSED_GROUPS_RAW = "[]";
const sidebarListeners = new Set<() => void>();
const sidebarGroupListeners = new Set<() => void>();

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function subscribeSidebarCollapsed(listener: () => void): () => void {
  sidebarListeners.add(listener);
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SIDEBAR_COLLAPSED_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener("storage", handleStorage);
  return () => {
    sidebarListeners.delete(listener);
    window.removeEventListener("storage", handleStorage);
  };
}

function writeSidebarCollapsed(next: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
  } catch {
    // Ignore storage write failures.
  }
  for (const listener of sidebarListeners) {
    listener();
  }
}

function readCollapsedGroupsRaw(): string {
  try {
    return (
      window.localStorage.getItem(SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY) ??
      EMPTY_COLLAPSED_GROUPS_RAW
    );
  } catch {
    return EMPTY_COLLAPSED_GROUPS_RAW;
  }
}

function parseCollapsedGroups(raw: string): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
    }
  } catch {
    // Ignore malformed storage values.
  }
  return new Set();
}

function subscribeCollapsedGroups(listener: () => void): () => void {
  sidebarGroupListeners.add(listener);
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener("storage", handleStorage);
  return () => {
    sidebarGroupListeners.delete(listener);
    window.removeEventListener("storage", handleStorage);
  };
}

function toggleCollapsedGroup(groupId: string): void {
  const next = new Set(parseCollapsedGroups(readCollapsedGroupsRaw()));
  if (next.has(groupId)) next.delete(groupId);
  else next.add(groupId);
  try {
    window.localStorage.setItem(
      SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY,
      JSON.stringify([...next].toSorted()),
    );
  } catch {
    // Ignore storage write failures.
  }
  for (const listener of sidebarGroupListeners) {
    listener();
  }
}

function hasActiveDescendant(item: AdminMenuItem, pathname: string): boolean {
  if (item.to) {
    return item.to === "/"
      ? pathname === "/"
      : pathname === item.to || pathname.startsWith(`${item.to}/`);
  }
  return item.children?.some((child) => hasActiveDescendant(child, pathname)) ?? false;
}

export const Route = createFileRoute("/_dashboard")({
  beforeLoad: async ({ context, location }) => {
    rejectFailedBootstrap(context.bootstrap);
    const decision = evaluateProtectedRoute(context.bootstrap, location.href);
    if (!decision.allowed) {
      throw redirect({
        to: decision.redirectTo,
        search: decision.search,
      });
    }

    const authConfig = await adminAuth.getAuthConfig();

    return {
      session: decision.session,
      authz: decision.authz,
      authConfig,
    };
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

function SidebarNav({
  className,
  items,
  collapsed = false,
  collapsedGroups,
  onToggleGroup,
  tooltip,
  onNavigate,
}: {
  className?: string;
  items: readonly AdminMenuItem[];
  collapsed?: boolean;
  collapsedGroups: ReadonlySet<string>;
  onToggleGroup: (groupId: string) => void;
  tooltip?: TooltipController<string>;
  onNavigate?: () => void;
}) {
  const t = useTranslations("shell");
  const pathname = useLocation({ select: (location) => location.pathname });

  const renderItem = (item: AdminMenuItem, index: number) => {
    if (item.children && item.children.length > 0) {
      const isGroupOpen = collapsed || !collapsedGroups.has(item.id);
      const isActiveGroup = hasActiveDescendant(item, pathname);
      const children = item.children;

      return (
        <Collapsible
          className="space-y-1"
          key={item.id}
          onOpenChange={() => {
            if (!collapsed) onToggleGroup(item.id);
          }}
          open={isGroupOpen}
        >
          <div className="relative flex h-8 items-center overflow-hidden">
            {collapsed ? (
              index > 0 ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-2 top-1/2 h-px -translate-y-1/2 bg-border/80"
                />
              ) : null
            ) : (
              <CollapsibleTrigger className="group flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 text-[11px] font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
                <span className="truncate">{item.label}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {!isGroupOpen && isActiveGroup ? (
                    <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                  ) : null}
                  <HugeiconsIcon
                    aria-hidden
                    className="size-3.5 -rotate-90 text-muted-foreground/70 transition-transform duration-150 group-aria-expanded:rotate-0 motion-reduce:transition-none"
                    icon={ArrowDown01Icon}
                    strokeWidth={2}
                  />
                </span>
              </CollapsibleTrigger>
            )}
          </div>
          <CollapsibleContent className="space-y-0.5">
            {children.map((child, childIndex) => {
              const previous = children[childIndex - 1];
              const showSectionDivider =
                !collapsed &&
                childIndex > 0 &&
                (previous?.section !== undefined || child.section !== undefined) &&
                previous?.section !== child.section;

              return (
                <Fragment key={child.id}>
                  {showSectionDivider ? (
                    <div aria-hidden className="mx-3 my-1.5 h-px bg-border/60" />
                  ) : null}
                  {renderItem(child, childIndex)}
                </Fragment>
              );
            })}
          </CollapsibleContent>
        </Collapsible>
      );
    }

    if (!item.to) return null;

    const link = (
      <Link
        key={item.id}
        activeOptions={{ exact: item.to === "/" }}
        activeProps={{
          className:
            "flex h-9 w-full items-center gap-2.5 overflow-hidden rounded-lg bg-primary/10 px-3 text-sm font-medium text-primary transition-colors",
        }}
        inactiveProps={{
          className:
            "flex h-9 w-full items-center gap-2.5 overflow-hidden rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        }}
        onClick={onNavigate}
        to={item.to}
      >
        {item.icon ? (
          <HugeiconsIcon aria-hidden className="size-4 shrink-0" icon={item.icon} strokeWidth={2} />
        ) : null}
        <span
          className={cn(
            "min-w-0 truncate whitespace-nowrap transition-opacity duration-150 motion-reduce:transition-none",
            collapsed ? "opacity-0" : "opacity-100",
          )}
        >
          {item.label}
        </span>
      </Link>
    );

    return tooltip ? (
      <TooltipTrigger controller={tooltip} key={item.id} payload={item.label} render={link} />
    ) : (
      link
    );
  };

  return (
    <nav aria-label={t("navigation")} className={cn("space-y-1 p-3", className)}>
      {items.map((item, index) => renderItem(item, index))}
    </nav>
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

function MobileNavigation({
  items,
  collapsedGroups,
  onToggleGroup,
  siteName,
  logoUrl,
}: {
  items: readonly AdminMenuItem[];
  collapsedGroups: ReadonlySet<string>;
  onToggleGroup: (groupId: string) => void;
  siteName: string;
  logoUrl: string;
}) {
  const t = useTranslations("shell");
  const [open, setOpen] = useState(false);

  return (
    <Sheet onOpenChange={setOpen} open={open}>
      <SheetTrigger
        render={
          <Button aria-label={t("openNav")} className="md:hidden" size="icon-sm" variant="ghost" />
        }
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Menu01Icon} strokeWidth={2} />
      </SheetTrigger>
      <SheetContent side="left">
        <SheetHeader className="min-h-14 shrink-0 flex-row items-center gap-2.5 border-b py-2 ps-4 pe-12">
          <BrandMark logoUrl={logoUrl} siteName={siteName} />
          <SheetTitle className="truncate">{siteName}</SheetTitle>
        </SheetHeader>
        <SheetBody className="p-0">
          <SidebarNav
            collapsedGroups={collapsedGroups}
            items={items}
            onNavigate={() => setOpen(false)}
            onToggleGroup={onToggleGroup}
          />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function DashboardShell() {
  const t = useTranslations("shell");
  const { session, publicSettings, authConfig } = Route.useRouteContext();
  const authz = useAuthz();
  const router = useRouter();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const sidebarCollapsed = useSyncExternalStore(
    subscribeSidebarCollapsed,
    readSidebarCollapsed,
    () => false,
  );
  const collapsedGroupsRaw = useSyncExternalStore(
    subscribeCollapsedGroups,
    readCollapsedGroupsRaw,
    () => EMPTY_COLLAPSED_GROUPS_RAW,
  );
  const collapsedGroups = useMemo(
    () => parseCollapsedGroups(collapsedGroupsRaw),
    [collapsedGroupsRaw],
  );
  const sidebarShortcutHint = useShortcutHint("mod+b");
  // 导航共用一个常驻提示框。切换时卸载它会重建触发链接，导致快捷键操作丢失焦点。
  const [sidebarTooltip] = useState(() => createTooltipController<string>());

  const toggleSidebar = useCallback(() => {
    writeSidebarCollapsed(!readSidebarCollapsed());
  }, []);

  useShortcut("mod+b", (event) => {
    event.preventDefault();
    toggleSidebar();
  });

  const signOutAction = useApiAction();
  const stopImpersonationAction = useApiAction();
  const confirmLeave = useConfirmLeave();

  const { messages } = useAdminPreferences();
  const aiEnabled = authConfig.aiEnabled === true;
  const hasChatPermission = useHasPermission(PERMISSIONS.AGENT_CHAT);
  const canUseCopilot = aiEnabled && !session.impersonatedBy && hasChatPermission;
  const [copilotOpen, setCopilotOpen] = useState(false);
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
  const menuTree = useMemo(
    () => buildAdminMenuTree(messages, { includeAiModules: aiEnabled }),
    [aiEnabled, messages],
  );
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
  const sidebarToggleLabel = sidebarCollapsed ? t("expandSidebar") : t("collapseSidebar");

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
          <aside
            className={cn(
              "hidden shrink-0 flex-col overflow-hidden border-r bg-card transition-[width] duration-200 ease-out motion-reduce:transition-none md:flex",
              sidebarCollapsed ? "w-16" : "w-60",
            )}
            data-collapsed={sidebarCollapsed ? "true" : "false"}
          >
            <div
              className={cn(
                "flex h-14 shrink-0 items-center overflow-hidden border-b transition-[padding] duration-200 ease-out motion-reduce:transition-none",
                sidebarCollapsed ? "ps-5 pe-4" : "px-4",
              )}
            >
              <TooltipTrigger
                controller={sidebarTooltip}
                payload={publicSettings.siteName}
                render={
                  <Link
                    aria-label={publicSettings.siteName}
                    className="flex w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-lg transition-opacity hover:opacity-90"
                    to="/"
                  />
                }
              >
                <BrandMark {...publicSettings} />
                <span
                  className={cn(
                    "min-w-0 truncate text-sm font-semibold tracking-tight whitespace-nowrap transition-opacity duration-150 motion-reduce:transition-none",
                    sidebarCollapsed ? "opacity-0" : "opacity-100",
                  )}
                >
                  {publicSettings.siteName}
                </span>
              </TooltipTrigger>
            </div>
            <SidebarNav
              className="no-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
              collapsed={sidebarCollapsed}
              collapsedGroups={collapsedGroups}
              items={visibleMenus}
              onToggleGroup={toggleCollapsedGroup}
              tooltip={sidebarTooltip}
            />
            <Tooltip controller={sidebarTooltip} disabled={!sidebarCollapsed}>
              <TooltipContent<string> side="right">
                {({ payload }) => (sidebarCollapsed ? payload : null)}
              </TooltipContent>
            </Tooltip>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <header className="h-14 shrink-0 border-b bg-card px-4 sm:px-6">
              <div className="mx-auto flex h-full w-full items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
                  <MobileNavigation
                    key={isMobile ? "mobile" : "desktop"}
                    collapsedGroups={collapsedGroups}
                    items={visibleMenus}
                    logoUrl={publicSettings.logoUrl}
                    onToggleGroup={toggleCollapsedGroup}
                    siteName={publicSettings.siteName}
                  />
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          aria-expanded={!sidebarCollapsed}
                          aria-keyshortcuts={sidebarShortcutHint.ariaKeyshortcuts}
                          aria-label={sidebarToggleLabel}
                          className="hidden shrink-0 md:inline-flex"
                          onClick={toggleSidebar}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        />
                      }
                    >
                      <HugeiconsIcon
                        aria-hidden
                        className="size-4"
                        icon={SidebarLeftIcon}
                        strokeWidth={2}
                      />
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      <span>{sidebarToggleLabel}</span>
                      <Kbd className="bg-background/15 px-1.5 text-[10px] text-background">
                        {sidebarShortcutHint.text}
                      </Kbd>
                    </TooltipContent>
                  </Tooltip>
                  <Separator
                    className="hidden h-4 md:block data-vertical:self-center"
                    orientation="vertical"
                  />
                  <HeaderBreadcrumb menuTree={menuTree} />
                </div>

                <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                  <CommandMenu
                    key={session.sessionId}
                    aiEnabled={aiEnabled}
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
                  <HeaderExportCenter />
                  <HeaderNoticeBell approvalsEnabled={canUseCopilot} />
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
        </div>
      </div>
    </ScheduleLaunch>
  );
}
