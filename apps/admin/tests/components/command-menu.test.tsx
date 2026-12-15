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
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
vi.mock("@/lib/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: false, permissions: [PERMISSIONS.SYSTEM_USER_LIST] }),
  useHasPermission: () => false,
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
