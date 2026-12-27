import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link, useLocation } from "@tanstack/react-router";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@tenson/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@tenson/ui/components/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  useSidebar,
} from "@tenson/ui/components/sidebar";
import { cn } from "@tenson/ui/lib/utils";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslations } from "use-intl";

import type { AdminMenuItem } from "../../lib/layout/menu";
import { BrandMark } from "./brand-mark";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "admin.sidebar.collapsed";
const SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY = "admin.sidebar.collapsedGroups";
const DEFAULT_COLLAPSED_GROUPS_RAW = JSON.stringify(["logs", "monitor"]);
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

export function writeSidebarCollapsed(next: boolean): void {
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
      DEFAULT_COLLAPSED_GROUPS_RAW
    );
  } catch {
    return DEFAULT_COLLAPSED_GROUPS_RAW;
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

function writeCollapsedGroups(groups: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(
      SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY,
      JSON.stringify([...groups].toSorted()),
    );
  } catch {
    // Ignore storage write failures.
  }
  for (const listener of sidebarGroupListeners) {
    listener();
  }
}

export function toggleCollapsedGroup(groupId: string): void {
  const next = new Set(parseCollapsedGroups(readCollapsedGroupsRaw()));
  if (next.has(groupId)) next.delete(groupId);
  else next.add(groupId);
  writeCollapsedGroups(next);
}

export function expandCollapsedGroup(groupId: string): void {
  const next = new Set(parseCollapsedGroups(readCollapsedGroupsRaw()));
  if (!next.has(groupId)) return;
  next.delete(groupId);
  writeCollapsedGroups(next);
}

export function useSidebarCollapsed() {
  const collapsed = useSyncExternalStore(
    subscribeSidebarCollapsed,
    readSidebarCollapsed,
    () => false,
  );
  const setOpen = useCallback((open: boolean) => {
    writeSidebarCollapsed(!open);
  }, []);
  const toggleSidebar = useCallback(() => {
    writeSidebarCollapsed(!readSidebarCollapsed());
  }, []);
  return { collapsed, open: !collapsed, setOpen, toggleSidebar } as const;
}

export function useSidebarCollapsedGroups() {
  const raw = useSyncExternalStore(
    subscribeCollapsedGroups,
    readCollapsedGroupsRaw,
    () => DEFAULT_COLLAPSED_GROUPS_RAW,
  );
  const collapsedGroups = useMemo(() => parseCollapsedGroups(raw), [raw]);
  return {
    collapsedGroups,
    toggleGroup: toggleCollapsedGroup,
    expandGroup: expandCollapsedGroup,
  } as const;
}

export function hasActiveDescendant(item: AdminMenuItem, pathname: string): boolean {
  if (item.to) {
    return item.to === "/"
      ? pathname === "/"
      : pathname === item.to || pathname.startsWith(`${item.to}/`);
  }
  return item.children?.some((child) => hasActiveDescendant(child, pathname)) ?? false;
}

export function findActiveGroupId(
  items: readonly AdminMenuItem[],
  pathname: string,
): string | null {
  for (const item of items) {
    if (item.children && item.children.length > 0 && hasActiveDescendant(item, pathname)) {
      return item.id;
    }
  }
  return null;
}

const TOP_BUTTON_CLASS =
  "h-9 gap-2.5 rounded-lg border border-transparent px-[9px] text-[13px] font-medium text-sidebar-foreground/75 transition-[background-color,border-color,color,width,height,padding] duration-150 ease-out hover:bg-sidebar-accent/80 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring/60 focus-visible:ring-inset data-active:border-border/80 data-active:bg-background data-active:font-medium data-active:text-foreground dark:data-active:border-white/10 dark:data-active:bg-sidebar-accent dark:data-active:text-sidebar-accent-foreground group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0! group-data-[collapsible=icon]:data-active:text-primary [&_svg]:text-sidebar-foreground/60 hover:[&_svg]:text-sidebar-accent-foreground data-active:[&_svg]:text-primary motion-reduce:transition-none";

const SUB_BUTTON_CLASS =
  "h-8 gap-2 rounded-lg border border-transparent px-[9px] text-[13px] text-sidebar-foreground/70 transition-[background-color,border-color,color] duration-150 ease-out hover:bg-sidebar-accent/80 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring/60 focus-visible:ring-inset data-active:border-border/80 data-active:bg-background data-active:font-medium data-active:text-foreground dark:data-active:border-white/10 dark:data-active:bg-sidebar-accent dark:data-active:text-sidebar-accent-foreground [&_svg]:text-sidebar-foreground/50 hover:[&_svg]:text-sidebar-accent-foreground data-active:[&_svg]:text-primary motion-reduce:transition-none";

export function AdminSidebar({
  items,
  collapsedGroups,
  onToggleGroup,
  onExpandGroup,
  onNavigate,
  siteName,
  logoUrl,
}: {
  items: readonly AdminMenuItem[];
  collapsedGroups: ReadonlySet<string>;
  onToggleGroup: (groupId: string) => void;
  onExpandGroup: (groupId: string) => void;
  onNavigate?: () => void;
  siteName: string;
  logoUrl: string;
}) {
  const t = useTranslations("shell");
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, state, setOpenMobile } = useSidebar();
  const isIconRail = !isMobile && state === "collapsed";
  const [openRailGroupId, setOpenRailGroupId] = useState<string | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const lastAutoExpandedPathRef = useRef<string | null>(null);

  // Leaving the rail unmounts its menus without firing onOpenChange.
  if (!isIconRail && openRailGroupId !== null) {
    setOpenRailGroupId(null);
  }

  const handleNavigate = useCallback(() => {
    setOpenRailGroupId(null);
    if (isMobile) setOpenMobile(false);
    onNavigate?.();
  }, [isMobile, onNavigate, setOpenMobile]);

  // Returning to a narrow viewport must not reopen a drawer dismissed by the desktop layout.
  useEffect(() => {
    if (!isMobile) setOpenMobile(false);
  }, [isMobile, setOpenMobile]);

  // When navigating to a route inside a collapsed parent (e.g. via Cmd+K or deep link),
  // reveal that parent automatically without preventing manual collapse on the same route.
  useEffect(() => {
    if (items.length === 0 || lastAutoExpandedPathRef.current === pathname) return;
    lastAutoExpandedPathRef.current = pathname;
    const activeGroupId = findActiveGroupId(items, pathname);
    if (activeGroupId && collapsedGroups.has(activeGroupId)) {
      onExpandGroup(activeGroupId);
    }
  }, [collapsedGroups, items, onExpandGroup, pathname]);

  // Keep the active navigation item visible inside the scrollable sidebar when routes change
  // or when a collapsed parent group expands to reveal the active link.
  useEffect(() => {
    const activeLink = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (activeLink && typeof activeLink.scrollIntoView === "function") {
      activeLink.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [collapsedGroups, pathname, state]);

  return (
    <Sidebar className="border-sidebar-border" collapsible="icon">
      <SidebarHeader className="h-14 shrink-0 justify-center border-b border-sidebar-border p-0 px-4 transition-[padding] duration-200 ease-out group-data-[collapsible=icon]:px-5 motion-reduce:transition-none">
        <Link
          aria-label={siteName}
          className="flex w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-lg transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-sidebar-ring/60 focus-visible:outline-none"
          onClick={handleNavigate}
          to="/"
        >
          <BrandMark logoUrl={logoUrl} siteName={siteName} />
          <span className="min-w-0 truncate text-sm font-semibold tracking-tight whitespace-nowrap transition-opacity duration-150 group-data-[collapsible=icon]:w-0 group-data-[collapsible=icon]:opacity-0 motion-reduce:transition-none">
            {siteName}
          </span>
        </Link>
      </SidebarHeader>

      <SidebarContent className="gap-0 overscroll-contain">
        <nav
          aria-label={t("navigation")}
          className="px-2.5 py-3 transition-[padding] duration-200 ease-out group-data-[collapsible=icon]:px-4 motion-reduce:transition-none"
          ref={navRef}
        >
          <SidebarMenu className="gap-1">
            {items.map((item) => {
              if (item.children && item.children.length > 0) {
                const children = item.children;
                const isActiveGroup = hasActiveDescendant(item, pathname);
                const isGroupOpen = !collapsedGroups.has(item.id);
                const isRailMenuOpen = isIconRail && openRailGroupId === item.id;

                if (isIconRail) {
                  return (
                    <SidebarMenuItem key={item.id}>
                      <DropdownMenu
                        onOpenChange={(open) => {
                          // A delayed close from the previous group must leave the new menu open.
                          setOpenRailGroupId((current) =>
                            open ? item.id : current === item.id ? null : current,
                          );
                        }}
                        open={isRailMenuOpen}
                      >
                        <SidebarMenuButton
                          aria-label={item.label}
                          className={cn(
                            TOP_BUTTON_CLASS,
                            "cursor-pointer data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground",
                          )}
                          data-active-group={isActiveGroup ? "true" : undefined}
                          isActive={isActiveGroup}
                          render={
                            <DropdownMenuTrigger
                              render={<button aria-label={item.label} type="button" />}
                            />
                          }
                          // Removing the tooltip wrapper remounts the trigger and breaks Escape focus restoration.
                          tooltip={
                            isRailMenuOpen ? { children: item.label, hidden: true } : item.label
                          }
                        >
                          {item.icon ? (
                            <HugeiconsIcon aria-hidden icon={item.icon} strokeWidth={1.85} />
                          ) : null}
                        </SidebarMenuButton>
                        <DropdownMenuContent
                          align="start"
                          className="w-52 min-w-48 p-1.5"
                          side="right"
                          sideOffset={10}
                        >
                          <DropdownMenuGroup>
                            <DropdownMenuLabel className="px-2.5 py-1.5 text-xs font-semibold text-muted-foreground">
                              {item.label}
                            </DropdownMenuLabel>
                            {children.map((child, childIndex) => {
                              if (!child.to) return null;
                              const previous = children[childIndex - 1];
                              const showSectionDivider =
                                childIndex > 0 &&
                                (previous?.section !== undefined || child.section !== undefined) &&
                                previous?.section !== child.section;
                              const isChildActive = hasActiveDescendant(child, pathname);

                              return (
                                <Fragment key={child.id}>
                                  {showSectionDivider ? (
                                    <DropdownMenuSeparator className="my-1" />
                                  ) : null}
                                  <DropdownMenuItem
                                    className={cn(
                                      "h-8 cursor-pointer gap-2.5 px-2.5 text-[13px]",
                                      isChildActive &&
                                        "bg-accent font-medium text-foreground [&_svg]:text-primary",
                                    )}
                                    render={<Link onClick={handleNavigate} to={child.to} />}
                                  >
                                    {child.icon ? (
                                      <HugeiconsIcon
                                        aria-hidden
                                        className="size-4 shrink-0 text-muted-foreground"
                                        icon={child.icon}
                                        strokeWidth={1.75}
                                      />
                                    ) : null}
                                    <span className="truncate">{child.label}</span>
                                  </DropdownMenuItem>
                                </Fragment>
                              );
                            })}
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </SidebarMenuItem>
                  );
                }

                return (
                  <SidebarMenuItem key={item.id}>
                    <Collapsible onOpenChange={() => onToggleGroup(item.id)} open={isGroupOpen}>
                      <SidebarMenuButton
                        className={cn(
                          TOP_BUTTON_CLASS,
                          "cursor-pointer",
                          isGroupOpen &&
                            isActiveGroup &&
                            "text-sidebar-foreground [&_svg]:text-sidebar-foreground/80",
                        )}
                        data-active-group={!isGroupOpen && isActiveGroup ? "true" : undefined}
                        isActive={!isGroupOpen && isActiveGroup}
                        render={<CollapsibleTrigger />}
                      >
                        {item.icon ? (
                          <HugeiconsIcon aria-hidden icon={item.icon} strokeWidth={1.85} />
                        ) : null}
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        <HugeiconsIcon
                          aria-hidden
                          className={cn(
                            "size-3.5! shrink-0 -rotate-90 transition-transform duration-150 group-aria-expanded/menu-button:rotate-0 motion-reduce:transition-none",
                            !isGroupOpen && isActiveGroup
                              ? "text-sidebar-foreground/70!"
                              : "text-sidebar-foreground/45!",
                          )}
                          icon={ArrowDown01Icon}
                          strokeWidth={2}
                        />
                      </SidebarMenuButton>

                      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0 motion-reduce:transition-none">
                        <SidebarMenuSub
                          className="ms-[17px] me-0 mt-1 mb-1.5 translate-x-0 gap-0.5 border-sidebar-border/80 py-0 ps-2.5 pe-0"
                          data-sidebar-submenu=""
                        >
                          {children.map((child, childIndex) => {
                            if (!child.to) return null;
                            const previous = children[childIndex - 1];
                            const showSectionDivider =
                              childIndex > 0 &&
                              (previous?.section !== undefined || child.section !== undefined) &&
                              previous?.section !== child.section;
                            const isChildActive = hasActiveDescendant(child, pathname);

                            return (
                              <Fragment key={child.id}>
                                {showSectionDivider ? (
                                  <li
                                    aria-hidden
                                    className="mx-2 my-1 h-px bg-sidebar-border/65"
                                    data-sidebar-section-divider=""
                                  />
                                ) : null}
                                <SidebarMenuSubItem>
                                  <SidebarMenuSubButton
                                    className={cn(SUB_BUTTON_CLASS, isMobile && "h-9 text-sm")}
                                    isActive={isChildActive}
                                    render={
                                      <Link
                                        activeOptions={{ exact: child.to === "/" }}
                                        aria-current={isChildActive ? "page" : undefined}
                                        onClick={handleNavigate}
                                        to={child.to}
                                      />
                                    }
                                  >
                                    {child.icon ? (
                                      <HugeiconsIcon
                                        aria-hidden
                                        icon={child.icon}
                                        strokeWidth={1.75}
                                      />
                                    ) : null}
                                    <span className="min-w-0 flex-1 truncate">{child.label}</span>
                                  </SidebarMenuSubButton>
                                </SidebarMenuSubItem>
                              </Fragment>
                            );
                          })}
                        </SidebarMenuSub>
                      </CollapsibleContent>
                    </Collapsible>
                  </SidebarMenuItem>
                );
              }

              if (!item.to) return null;
              const isLeafActive = hasActiveDescendant(item, pathname);

              return (
                <SidebarMenuItem key={item.id}>
                  <SidebarMenuButton
                    className={TOP_BUTTON_CLASS}
                    isActive={isLeafActive}
                    render={
                      <Link
                        activeOptions={{ exact: item.to === "/" }}
                        aria-current={isLeafActive ? "page" : undefined}
                        onClick={handleNavigate}
                        to={item.to}
                      />
                    }
                    tooltip={item.label}
                  >
                    {item.icon ? (
                      <HugeiconsIcon aria-hidden icon={item.icon} strokeWidth={1.85} />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate group-data-[collapsible=icon]:sr-only">
                      {item.label}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </nav>
      </SidebarContent>

      <SidebarRail />
    </Sidebar>
  );
}
