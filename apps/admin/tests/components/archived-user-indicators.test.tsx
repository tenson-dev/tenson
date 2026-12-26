// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { cleanup, render as renderView, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuditDiffSheet } from "@/components/logs/audit-diff-sheet";
import { LoginLogDetailSheet } from "@/components/logs/login-log-detail-sheet";
import {
  NoticeAttribution,
  NoticeInboxAttribution,
} from "@/components/notices/notice-preview-dialog";
import en from "@/i18n/messages/en-US";
import ja from "@/i18n/messages/ja-JP";
import zh from "@/i18n/messages/zh-CN";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

const fetchAuditDetail = vi.hoisted(() => vi.fn<(request: Request) => Promise<Response>>());
vi.mock("@/lib/api/client", async () => {
  const { createApiClient } = await import("@tenson/api-client");
  return {
    $api: createApiClient({ baseUrl: "https://api.example.test", fetch: fetchAuditDetail })
      .apiQuery,
  };
});

describe("Archived User indicators and soft-delete confirmation copy", () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    client = new QueryClient();
    return bindTestRegionalPreferences();
  });

  afterEach(() => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  });

  it("describes soft-delete archival, username/email reuse, and history retention in all three locales", () => {
    expect(zh.system.users.deleteDescription).not.toContain("永久删除");
    expect(zh.system.users.deleteDescription).toContain("归档");
    expect(zh.system.users.deleteDescription).toContain("复用");
    expect(zh.system.users.deleteDescription).toContain("保留");

    expect(en.system.users.deleteDescription).not.toMatch(/permanently delete/i);
    expect(en.system.users.deleteDescription).toMatch(/archive/i);
    expect(en.system.users.deleteDescription).toMatch(/reused/i);
    expect(en.system.users.deleteDescription).toMatch(/preserved/i);

    expect(ja.system.users.deleteDescription).not.toContain("完全に削除");
    expect(ja.system.users.deleteDescription).toContain("アーカイブ");
    expect(ja.system.users.deleteDescription).toContain("再利用");
    expect(ja.system.users.deleteDescription).toContain("保持");
  });

  it("shows an archived badge and suppresses the /system/users?keyword link in LoginLogDetailSheet when userArchived is true", async () => {
    const baseLog: ApiComponents["schemas"]["LoginLogItem"] = {
      id: 42,
      userId: "archived-user-id",
      username: "review03history",
      userName: "历史同名人员",
      userArchived: true,
      ip: "192.168.10.42",
      userAgent: "TestAgent/1.0",
      status: "success",
      failReason: null,
      createdAt: "2026-12-14T00:00:00.000Z",
    };

    const renderWithRouter = async (log: ApiComponents["schemas"]["LoginLogItem"]) => {
      const rootRoute = createRootRoute({ component: () => <Outlet /> });
      const indexRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => <LoginLogDetailSheet log={log} onOpenChange={() => {}} open />,
      });
      const usersRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/system/users",
        component: () => <div>users</div>,
      });
      const router = createRouter({
        routeTree: rootRoute.addChildren([indexRoute, usersRoute]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });
      await router.load();
      renderView(
        <QueryClientProvider client={client}>
          <UiLocaleProvider locale="zh-CN">
            <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
              <RouterProvider router={router} />
            </IntlProvider>
          </UiLocaleProvider>
        </QueryClientProvider>,
      );
    };

    await renderWithRouter(baseLog);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("review03history");
    expect(dialog.textContent).toContain("已归档");
    expect(dialog.querySelector('a[href*="/system/users"]')).toBeNull();

    cleanup();
    await renderWithRouter({ ...baseLog, userId: "active-user-id", userArchived: false });
    const activeDialog = await screen.findByRole("dialog");
    expect(activeDialog.textContent).not.toContain("已归档");
    const userLink = activeDialog.querySelector<HTMLAnchorElement>('a[href*="/system/users"]');
    expect(userLink?.getAttribute("href")).toContain("keyword=review03history");
  });

  it("renders archived badges for both the actor User and impersonating actor in AuditDiffSheet", async () => {
    const detail: ApiComponents["schemas"]["AuditLogDetail"] = {
      actorType: "user",
      interruptId: null,
      id: 77,
      userId: "archived-target",
      username: "review03history",
      userName: "历史被代理账号",
      userArchived: true,
      impersonatedBy: "archived-admin",
      impersonatedByUsername: "old_admin",
      impersonatedByName: "历史管理员",
      impersonatedByArchived: true,
      sessionId: "sess-1",
      apiKeyId: null,
      action: "POST /api/notices",
      method: "POST",
      path: "/api/notices",
      statusCode: 201,
      ip: "192.168.10.42",
      durationMs: 12,
      hasDiff: false,
      createdAt: "2026-12-14T00:00:00.000Z",
      payload: null,
    };
    fetchAuditDetail.mockResolvedValue(Response.json(detail));

    renderView(
      <QueryClientProvider client={client}>
        <UiLocaleProvider locale="zh-CN">
          <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
            <AuditDiffSheet logId={77} onOpenChange={() => {}} open />
          </IntlProvider>
        </UiLocaleProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toContain("历史管理员");
      expect(dialog.textContent).toContain("历史被代理账号");
      // 3 archived badges: impersonator in banner, impersonated subject in banner, and actor field
      const matches = dialog.textContent?.match(/已归档/gu) ?? [];
      expect(matches.length).toBeGreaterThanOrEqual(3);
    });
  });

  it("renders archived badges in NoticeAttribution and NoticeInboxAttribution", () => {
    const notice: ApiComponents["schemas"]["NoticeItem"] = {
      id: 9,
      title: "历史公告",
      content: { type: "doc" },
      noticeType: "notice",
      status: "revoked",
      publicationNumber: 1,
      createdBy: "u1",
      createdByName: "甲",
      createdByArchived: true,
      publishedBy: "u2",
      publishedByName: "乙",
      publishedByArchived: true,
      revokedBy: "u3",
      revokedByName: "丙",
      revokedByArchived: true,
      publishedAt: "2026-12-14T00:00:00.000Z",
      revokedAt: "2026-12-14T01:00:00.000Z",
      createdAt: "2026-12-13T23:00:00.000Z",
      updatedAt: "2026-12-14T01:00:00.000Z",
      readCount: null,
    };

    const html = renderToStaticMarkup(
      <IntlProvider locale="zh-CN" messages={zh} timeZone="Asia/Shanghai">
        <NoticeAttribution notice={notice} />
        <NoticeInboxAttribution
          notice={{
            publishedByName: "乙",
            publishedByArchived: true,
            publishedAt: "2026-12-14T00:00:00.000Z",
          }}
        />
      </IntlProvider>,
    );
    const archivedCount = html.match(/已归档/gu)?.length ?? 0;
    expect(archivedCount).toBe(4);
  });
});
