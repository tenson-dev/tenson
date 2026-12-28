// @vitest-environment happy-dom
import { SidebarProvider } from "@tenson/ui/components/sidebar";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AdminSidebar,
  expandCollapsedGroup,
  findActiveGroupId,
  toggleCollapsedGroup,
  useSidebarCollapsedGroups,
} from "@/components/layout/admin-sidebar";
import zh from "@/i18n/messages/zh-CN";
import { buildAdminMenuTree, filterMenuTree, MENU_LEAF_SECTIONS } from "@/lib/layout/menu";

const locationState = vi.hoisted(() => ({ pathname: "/" }));

vi.mock("@tanstack/react-router", () => ({
  useLocation: <T,>(opts?: { select?: (loc: { pathname: string }) => T }) =>
    opts?.select ? opts.select({ pathname: locationState.pathname }) : locationState,
  Link: ({
    to,
    activeOptions,
    activeProps,
    inactiveProps,
    className,
    children,
    onClick,
    ...rest
  }: {
    to: string;
    activeOptions?: { exact?: boolean };
    activeProps?: { className?: string };
    inactiveProps?: { className?: string };
    className?: string;
    children?: ReactNode;
    onClick?: () => void;
    [key: string]: unknown;
  }) => {
    const isActive = activeOptions?.exact
      ? locationState.pathname === to
      : locationState.pathname === to || locationState.pathname.startsWith(`${to}/`);
    const resolvedClass = [className, isActive ? activeProps?.className : inactiveProps?.className]
      .filter(Boolean)
      .join(" ");
    return (
      <a
        aria-current={isActive ? "page" : undefined}
        className={resolvedClass}
        href={to}
        onClick={(event) => {
          event.preventDefault();
          onClick?.();
        }}
        {...rest}
      >
        {children}
      </a>
    );
  },
}));

const fullMenu = filterMenuTree(buildAdminMenuTree(zh), { isSuperAdmin: true, permissions: [] });

function SidebarHarness({
  open = true,
  onOpenChange,
  onNavigate,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onNavigate?: () => void;
}) {
  const { collapsedGroups, toggleGroup, expandGroup } = useSidebarCollapsedGroups();
  return (
    <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
      <SidebarProvider onOpenChange={onOpenChange} open={open}>
        <AdminSidebar
          collapsedGroups={collapsedGroups}
          items={fullMenu}
          logoUrl=""
          onExpandGroup={expandGroup}
          onNavigate={onNavigate}
          onToggleGroup={toggleGroup}
          siteName="Tenson"
        />
      </SidebarProvider>
    </IntlProvider>
  );
}

beforeEach(() => {
  locationState.pathname = "/";
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("AdminSidebar UI and UX behavior", () => {
  it("renders Agent as the first parent menu with Monitor and Logs collapsed by default", () => {
    render(<SidebarHarness />);
    const nav = screen.getByRole("navigation", { name: zh.shell.navigation });
    const groupButtons = Array.from(nav.querySelectorAll("button[aria-expanded]"));
    expect(groupButtons.slice(0, 4).map((button) => button.textContent?.trim())).toEqual([
      "AI 智能体",
      "系统管理",
      "系统监控",
      "日志管理",
    ]);
    expect(groupButtons.slice(0, 4).map((button) => button.getAttribute("aria-expanded"))).toEqual([
      "true",
      "true",
      "false",
      "false",
    ]);
    for (const button of groupButtons) {
      // Every top-level parent menu has both a leading directory icon and trailing chevron
      expect(button.querySelectorAll("svg").length).toBe(2);
    }
    // Expand Monitor to verify all built-in section dividers render without text headers.
    fireEvent.click(screen.getByRole("button", { name: "系统监控" }));
    const sectionStarts = Array.from(nav.querySelectorAll("[data-sidebar-section-divider] + li a"))
      .map((link) => link.getAttribute("href")!)
      .filter((to) => Object.hasOwn(MENU_LEAF_SECTIONS, to));
    expect(sectionStarts).toEqual([
      "/agent/definitions",
      "/agent/runs",
      "/agent/models",
      "/system/notices",
      "/system/dictionaries",
      "/monitor/jobs",
      "/monitor/diagnostics",
    ]);
  });

  it("auto-expands a collapsed group when navigating into it, while allowing manual collapse on the same route", () => {
    toggleCollapsedGroup("system");
    locationState.pathname = "/system/users";

    const { rerender } = render(<SidebarHarness />);
    const systemTrigger = screen.getByRole("button", { name: "系统管理" });
    expect(systemTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("link", { name: "用户管理" }).getAttribute("aria-current")).toBe(
      "page",
    );

    // Manually collapsing while staying on /system/users must succeed and mark the group active
    fireEvent.click(systemTrigger);
    expect(systemTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(systemTrigger.getAttribute("data-active-group")).toBe("true");

    // Navigating to another route inside System auto-expands it again
    locationState.pathname = "/system/roles";
    rerender(<SidebarHarness />);
    expect(systemTrigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("scrolls the active link into view when the route changes", () => {
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    locationState.pathname = "/logs/audit";

    render(<SidebarHarness />);
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("supports collapsed icon-rail mode with parent flyout menus and SidebarRail toggling", () => {
    const onOpenChange = vi.fn();
    locationState.pathname = "/agent/knowledge";
    render(
      <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
        <SidebarProvider onOpenChange={onOpenChange} open={false}>
          <AdminSidebar
            collapsedGroups={new Set()}
            items={fullMenu}
            logoUrl=""
            onExpandGroup={expandCollapsedGroup}
            onToggleGroup={toggleCollapsedGroup}
            siteName="Tenson"
          />
        </SidebarProvider>
      </IntlProvider>,
    );

    const sidebar = document.querySelector('[data-slot="sidebar"]');
    expect(sidebar?.getAttribute("data-state")).toBe("collapsed");
    expect(sidebar?.querySelectorAll("[data-sidebar-submenu]").length).toBe(0);

    const agentTrigger = screen.getByRole("button", { name: "AI 智能体" });
    expect(agentTrigger.getAttribute("data-active-group")).toBe("true");
    fireEvent.click(agentTrigger);
    expect(screen.getByRole("menuitem", { name: "知识库" })).toBeDefined();

    const rail = document.querySelector<HTMLButtonElement>('[data-slot="sidebar-rail"]');
    expect(rail).not.toBeNull();
    fireEvent.click(rail!);
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it("keeps the collapsed group trigger mounted and restores focus to it on Escape", async () => {
    const user = userEvent.setup();
    render(<SidebarHarness open={false} />);
    const trigger = screen.getByRole("button", { name: "系统管理" });

    await user.click(trigger);
    expect(screen.getByRole("menuitem", { name: "用户管理" })).toBeDefined();
    expect(screen.getByRole("button", { name: "系统管理" })).toBe(trigger);
    await waitFor(() =>
      expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("keeps only the latest group menu open in the collapsed icon rail", async () => {
    render(<SidebarHarness open={false} />);

    fireEvent.click(screen.getByRole("button", { name: "AI 智能体" }));
    expect(screen.getByRole("menuitem", { name: "知识库" })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "系统管理" }));
    expect(screen.getByRole("menuitem", { name: "用户管理" })).toBeDefined();
    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "知识库" })).toBeNull();
      expect(screen.getAllByRole("menu")).toHaveLength(1);
    });
  });

  it("does not reopen the previous menu when returning to the icon rail", () => {
    const { rerender } = render(<SidebarHarness open={false} />);
    fireEvent.click(screen.getByRole("button", { name: "AI 智能体" }));
    expect(screen.getByRole("menuitem", { name: "知识库" })).toBeDefined();

    rerender(<SidebarHarness open />);
    rerender(<SidebarHarness open={false} />);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("finds active group id accurately for nested and root routes", () => {
    expect(findActiveGroupId(fullMenu, "/")).toBeNull();
    expect(findActiveGroupId(fullMenu, "/agent/chat")).toBe("agent");
    expect(findActiveGroupId(fullMenu, "/system/users/u-1")).toBe("system");
    expect(findActiveGroupId(fullMenu, "/monitor/jobs")).toBe("monitor");
    expect(findActiveGroupId(fullMenu, "/monitor/diagnostics")).toBe("monitor");
    expect(findActiveGroupId(fullMenu, "/logs/audit")).toBe("logs");
  });

  it("invokes onNavigate when clicking a navigation link", () => {
    const onNavigate = vi.fn();
    render(<SidebarHarness onNavigate={onNavigate} />);

    fireEvent.click(screen.getByRole("link", { name: "对话" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});
