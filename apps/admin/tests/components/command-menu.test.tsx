// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { PERMISSIONS } from "@workspace/shared";
import { act } from "react";
import { IntlProvider } from "use-intl";
import { expect, it, vi } from "vitest";

import { CommandMenu } from "@/components/command-menu";
import ja from "@/i18n/messages/ja-JP";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/color-scheme";
import { buildAdminMenuTree } from "@/lib/menu";

const navigate = vi.fn();
const savePreferences = vi.fn();
const authzState = vi.hoisted(() => ({
  isSuperAdmin: false,
  permissions: [] as string[],
  hasChat: false,
}));
authzState.permissions = [PERMISSIONS.SYSTEM_USER_LIST];
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
vi.mock("@/lib/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: authzState.isSuperAdmin, permissions: authzState.permissions }),
  useHasPermission: (code: string) =>
    authzState.isSuperAdmin || (code === PERMISSIONS.AGENT_CHAT && authzState.hasChat),
}));
vi.mock("@/i18n/preferences-provider", () => ({
  useAdminPreferences: () => ({ locale: "ja-JP", pending: false, savePreferences }),
}));

it("shows only authorized menu names but lets a path select and open its page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const agent = createAgent();
  try {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="ja-JP" messages={ja} timeZone="Asia/Tokyo">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            <CommandMenu menuTree={buildAdminMenuTree(ja)} onSignOut={vi.fn()} signingOut={false} />
          </AdminColorSchemeContext>
        </IntlProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    const menu = agent.snapshot().find((entry) => entry.component === "command");
    expect(menu?.label).toBe(ja.shell.commandPlaceholder);
    const list = screen.getByRole("listbox");
    expect(list.tabIndex).toBe(-1);
    expect(list.textContent).toContain("システム管理");
    expect(list.textContent).toContain(ja.shell.account);
    expect(list.textContent).toContain(ja.shell.commandActions);
    expect(list.textContent).not.toContain("ロール管理");
    expect(list.textContent).not.toContain("/system/users");
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: menu!.ref, action: "setQuery", args: ["/system/users"] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    const match = list.querySelector('[role="option"][aria-selected="true"]');
    expect(match?.textContent).toBe("ユーザー管理");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/system/users" });
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("omits AI Agent navigation and Copilot action from Cmd+K when AI is disabled and exposes them when enabled", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  authzState.isSuperAdmin = true;
  authzState.permissions = [PERMISSIONS.AGENT_CHAT];
  authzState.hasChat = true;
  navigate.mockClear();
  const agent = createAgent();
  try {
    const { rerender } = render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="ja-JP" messages={ja} timeZone="Asia/Tokyo">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            <CommandMenu
              aiEnabled={false}
              copilotSessionId="session-1"
              menuTree={buildAdminMenuTree(ja, { includeAiModules: true })}
              onSignOut={vi.fn()}
              signingOut={false}
            />
          </AdminColorSchemeContext>
        </IntlProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    const disabledList = screen.getByRole("listbox");
    expect(disabledList.textContent).not.toContain(ja.permissions[PERMISSIONS.AGENT]);
    expect(disabledList.textContent).not.toContain(ja.permissions[PERMISSIONS.AGENT_CHAT]);
    expect(disabledList.textContent).not.toContain(ja.shell.copilot.open);

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="ja-JP" messages={ja} timeZone="Asia/Tokyo">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            <CommandMenu
              aiEnabled
              copilotSessionId="session-1"
              menuTree={buildAdminMenuTree(ja, { includeAiModules: true })}
              onSignOut={vi.fn()}
              signingOut={false}
            />
          </AdminColorSchemeContext>
        </IntlProvider>
      </QueryClientProvider>,
    );

    const enabledList = screen.getByRole("listbox");
    expect(enabledList.textContent).toContain(ja.permissions[PERMISSIONS.AGENT]);
    expect(enabledList.textContent).toContain(ja.permissions[PERMISSIONS.AGENT_CHAT]);
    expect(enabledList.textContent).toContain(ja.shell.copilot.open);

    const menu = agent.snapshot().find((entry) => entry.component === "command");
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: menu!.ref, action: "setQuery", args: ["/agent/chat"] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    const match = enabledList.querySelector('[role="option"][aria-selected="true"]');
    expect(match?.textContent).toBe(ja.permissions[PERMISSIONS.AGENT_CHAT]);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/agent/chat" });
  } finally {
    authzState.isSuperAdmin = false;
    authzState.permissions = [PERMISSIONS.SYSTEM_USER_LIST];
    authzState.hasChat = false;
    cleanup();
    vi.unstubAllGlobals();
  }
});
