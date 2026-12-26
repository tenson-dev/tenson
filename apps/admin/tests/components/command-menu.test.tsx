// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { act } from "react";
import { IntlProvider } from "use-intl";
import { expect, it, vi } from "vitest";

import { CommandMenu } from "@/components/layout/command-menu";
import ja from "@/i18n/messages/ja-JP";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/layout/color-scheme";
import { buildAdminMenuTree } from "@/lib/layout/menu";

const navigate = vi.fn();
const savePreferences = vi.fn();
const authzState = vi.hoisted(() => ({ permissions: [] as string[] }));
authzState.permissions = [PERMISSIONS.SYSTEM_USER_LIST];
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
vi.mock("@/lib/auth/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: false, permissions: authzState.permissions }),
  useHasPermission: (code: string) => authzState.permissions.includes(code),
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

it("keeps Metering available without chat Permission and adds Copilot when granted", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  navigate.mockClear();
  const agent = createAgent();
  const client = new QueryClient();
  const menuView = () => (
    <QueryClientProvider client={client}>
      <IntlProvider locale="ja-JP" messages={ja} timeZone="Asia/Tokyo">
        <AdminColorSchemeContext value={createAdminColorScheme("light")}>
          <CommandMenu
            copilotSessionId="session-1"
            menuTree={buildAdminMenuTree(ja)}
            onSignOut={vi.fn()}
            signingOut={false}
          />
        </AdminColorSchemeContext>
      </IntlProvider>
    </QueryClientProvider>
  );
  try {
    authzState.permissions = [PERMISSIONS.AGENT_METERING_LIST];
    const { rerender } = render(menuView());
    fireEvent.click(screen.getByRole("button"));
    const list = screen.getByRole("listbox");
    expect(list.textContent).toContain(ja.permissions[PERMISSIONS.AGENT]);
    expect(list.textContent).toContain(ja.permissions[PERMISSIONS.AGENT_METERING_LIST]);
    expect(list.textContent).not.toContain(ja.permissions[PERMISSIONS.AGENT_CHAT]);
    expect(list.textContent).not.toContain(ja.shell.copilot.open);

    authzState.permissions = [PERMISSIONS.AGENT_METERING_LIST, PERMISSIONS.AGENT_CHAT];
    rerender(menuView());
    expect(list.textContent).toContain(ja.permissions[PERMISSIONS.AGENT_CHAT]);
    expect(list.textContent).toContain(ja.shell.copilot.open);

    const menu = agent.snapshot().find((entry) => entry.component === "command");
    await act(async () => {
      const result = await agent.act({
        steps: [{ ref: menu!.ref, action: "setQuery", args: ["/agent/chat"] }],
      });
      expect(result.ok, result.error?.message).toBe(true);
    });
    const match = list.querySelector('[role="option"][aria-selected="true"]');
    expect(match?.textContent).toBe(ja.permissions[PERMISSIONS.AGENT_CHAT]);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/agent/chat" });
  } finally {
    authzState.permissions = [PERMISSIONS.SYSTEM_USER_LIST];
    cleanup();
    vi.unstubAllGlobals();
  }
});
