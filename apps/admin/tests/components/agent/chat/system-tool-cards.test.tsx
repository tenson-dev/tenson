// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it } from "vitest";

import {
  isSystemReadonlyToolName,
  SystemToolTrace,
} from "@/components/agent/chat/system-tool-cards";
import enMessages from "@/i18n/messages/en-US";
import jaMessages from "@/i18n/messages/ja-JP";
import zhMessages from "@/i18n/messages/zh-CN";

afterEach(cleanup);

function renderTrace(
  props: Parameters<typeof SystemToolTrace>[0],
  locale: "en-US" | "zh-CN" | "ja-JP" = "en-US",
) {
  const messages = locale === "zh-CN" ? zhMessages : locale === "ja-JP" ? jaMessages : enMessages;
  return render(
    <IntlProvider locale={locale} messages={messages} timeZone="UTC">
      <SystemToolTrace {...props} />
    </IntlProvider>,
  );
}

describe("SystemToolTrace", () => {
  it("recognizes built-in system read-only tool names only", () => {
    expect(isSystemReadonlyToolName("getDepartmentTree")).toBe(true);
    expect(isSystemReadonlyToolName("compareRoles")).toBe(true);
    expect(isSystemReadonlyToolName("searchAuditLogs")).toBe(true);
    expect(isSystemReadonlyToolName("searchLoginLogs")).toBe(true);
    expect(isSystemReadonlyToolName("getSystemSettings")).toBe(true);
    expect(isSystemReadonlyToolName("updateUserStatus")).toBe(false);
    expect(isSystemReadonlyToolName("mcp__srv__tool")).toBe(false);
  });

  it("renders localized summaries for Department tree, Role diff, and log searches", () => {
    renderTrace({
      part: { name: "getDepartmentTree", arguments: "{}" },
      result: {
        state: "complete",
        content: JSON.stringify({ found: true, totalDepartments: 3, totalUsers: 12 }),
      },
    });
    expect(screen.getByText("Department tree")).toBeTruthy();
    expect(screen.getByText("3 visible Departments, 12 Users")).toBeTruthy();
    cleanup();

    renderTrace(
      {
        part: { name: "compareRoles", arguments: "{}" },
        result: {
          state: "complete",
          content: JSON.stringify({
            found: true,
            onlyInLeft: ["a"],
            onlyInRight: ["b", "c"],
            commonCount: 4,
          }),
        },
      },
      "zh-CN",
    );
    expect(screen.getByText("角色权限对比")).toBeTruthy();
    expect(screen.getByText("左侧独有 1 项，右侧独有 2 项，共有 4 项")).toBeTruthy();
    cleanup();

    renderTrace(
      {
        part: { name: "searchAuditLogs", arguments: "{}" },
        result: {
          state: "complete",
          content: JSON.stringify({ total: 5, summary: { success: 3, failure: 2 } }),
        },
      },
      "ja-JP",
    );
    expect(screen.getByText("監査ログ検索")).toBeTruthy();
    expect(screen.getByText("合計 5 件（成功 3、失敗 2）")).toBeTruthy();
  });

  it("renders running, not-found, declined, and failed states", () => {
    renderTrace({ part: { name: "getRole", arguments: "{}" } });
    expect(screen.getByText("Querying…")).toBeTruthy();
    cleanup();

    renderTrace({
      part: { name: "getRole", arguments: "{}" },
      result: { state: "complete", content: JSON.stringify({ found: false, role: null }) },
    });
    expect(screen.getByText("No matching record")).toBeTruthy();
    cleanup();

    renderTrace({
      part: { name: "getSystemSettings", arguments: "{}" },
      result: { state: "complete", outcome: "denied" },
    });
    expect(screen.getByText("Declined")).toBeTruthy();
    cleanup();

    renderTrace({
      part: { name: "searchLoginLogs", arguments: "{}" },
      result: { state: "complete", error: "FORBIDDEN" },
    });
    expect(screen.getByText("Failed")).toBeTruthy();
  });
});
