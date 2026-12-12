// @vitest-environment happy-dom
import { createAgent } from "@ui-sdk/react/agent";
import { PERMISSIONS } from "@workspace/shared";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { expect, it, vi } from "vitest";

import { CommandMenu } from "@/components/command-menu";
import ja from "@/i18n/messages/ja-JP";
import { buildAdminMenuTree } from "@/lib/menu";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
vi.mock("@/lib/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: false, permissions: [PERMISSIONS.SYSTEM_USER_LIST] }),
}));

it("shows only authorized menu names but lets a path select and open its page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const agent = createAgent();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <IntlProvider locale="ja-JP" messages={ja} timeZone="Asia/Tokyo">
          <CommandMenu menuTree={buildAdminMenuTree(ja)} />
        </IntlProvider>,
      );
    });
    await act(async () => container.querySelector("button")!.click());
    const menu = agent.snapshot().find((entry) => entry.component === "command");
    expect(menu?.label).toContain("メニュー");
    const list = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(list.tabIndex).toBe(-1);
    expect(list.textContent).toContain("システム管理");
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
    await act(async () => {
      document
        .querySelector('[role="combobox"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/system/users" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
