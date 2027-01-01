// @vitest-environment happy-dom
import type { FetchEventSourceInit } from "@microsoft/fetch-event-source";
import { createRootRoute, createRoute } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { toast } from "@tenson/ui/components/toast";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { HeaderExportCenter } from "@/components/layout/header-export-center";
import { HeaderNotificationCenter } from "@/components/layout/header-notification-center";
import { RealtimeProvider } from "@/components/layout/realtime-provider";
import { UnreadSummaryCard } from "@/components/workbench/unread-summary-card";
import { Route as History } from "@/routes/_dashboard/notifications";

import { agent, performAgentAction } from "../support/agent-confirmation";
import {
  chooseAgentFilter,
  expectNamedControls,
  renderAgentRoute,
} from "../support/agent-route-harness";

const { api, server, requestPaths } = await vi.hoisted(() => import("../support/api-server"));
let stream: FetchEventSourceInit;
vi.mock("@microsoft/fetch-event-source", () => ({
  EventStreamContentType: "text/event-stream",
  fetchEventSource: async (_url: string, options: FetchEventSourceInit) => {
    stream = options;
  },
}));
function push(event: string, payload: object) {
  act(() => stream.onmessage?.({ id: "", event, data: JSON.stringify(payload) }));
}

const createdAt = "2026-12-20T12:30:00.000Z";
const notification: ApiComponents["schemas"]["NotificationItem"] = {
  id: "event-1",
  topicKey: "ops.webhook_health",
  group: "ops",
  eventType: "webhook.health_degraded",
  severity: "warning",
  title: "Webhook 投递异常",
  actionUrl: null,
  createdAt,
  readAt: null,
};

const notice: ApiComponents["schemas"]["NoticeInboxItem"] = {
  id: 7,
  publicationNumber: 1,
  title: "周末维护",
  noticeType: "notice",
  excerpt: "维护摘要",
  isRead: false,
  publishedAt: createdAt,
  publishedByName: null,
  publishedByArchived: false,
  readAt: null,
};

beforeEach(() => {
  toast.dismiss();
  server.use(
    api.get("/api/notices/inbox", ({ response }) =>
      response(200).json({
        items: [],
        total: 0,
        unreadCount: 0,
        page: 1,
        pageSize: 1,
      }),
    ),
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items: [notification],
        total: 1,
        unreadCount: 1,
        scopedUnreadCount: 1,
        page: 1,
        pageSize: 1,
        groups: ["ops"],
      }),
    ),
  );
});

async function openBell(count = 1, readOnly = false) {
  const route = createRoute({
    getParentRoute: createRootRoute,
    path: "/",
    component: () => (
      <>
        <RealtimeProvider sessionId="reader" />
        <HeaderNotificationCenter approvalsEnabled={false} readOnly={readOnly} />
      </>
    ),
  });
  const router = await renderAgentRoute(route, "/", []);
  const name = `通知中心（${count} 条待处理）`;
  await screen.findByRole("button", { name });
  const ref = expectNamedControls([name]);
  await performAgentAction({ ref: ref(name), action: "press" });
  return { router, sheet: await screen.findByRole("dialog", { name: "通知中心" }) };
}

it("opens an unlinked Notification as plain text and marks it read from the detail dialog", async () => {
  const body = "投递失败，请检查 <receiver>。";
  let readAt: string | null = null;
  server.use(
    api.get("/api/notifications/{id}", ({ response }) =>
      response(200).json({ ...notification, body, readAt }),
    ),
    api.post("/api/notifications/{id}/read", ({ response }) => {
      readAt = createdAt;
      return response(200).json({ unreadCount: 0 });
    }),
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items: [{ ...notification, readAt }],
        total: 1,
        unreadCount: readAt ? 0 : 1,
        scopedUnreadCount: readAt ? 0 : 1,
        page: 1,
        pageSize: 10,
        groups: ["ops"],
      }),
    ),
  );
  const { sheet } = await openBell();
  await within(sheet).findByText("警告");
  const open = "Webhook 投递异常 (#event-1)";
  const getRef = expectNamedControls(["通知分区", open], sheet);
  await performAgentAction({ ref: getRef(open), action: "press" });
  const detail = await screen.findByRole("dialog", { name: notification.title });
  expect(await within(detail).findByText(body)).toBeDefined();
  expect(requestPaths("POST")).toEqual([]);
  const detailRef = expectNamedControls(["标记为已读"], detail);
  await performAgentAction({ ref: detailRef("标记为已读"), action: "press" });
  await within(detail).findByText("已读");
  await waitFor(() => expect(screen.queryByTestId("notice-unread-badge")).toBeNull());
  expect(requestPaths("POST")).toEqual(["/api/notifications/event-1/read"]);
});

it("marks a linked Notification read before navigating to its destination", async () => {
  const actionUrl = "/?tab=deliveries";
  const committed = Promise.withResolvers<void>();
  let read = false;
  server.use(
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items: [{ ...notification, actionUrl, readAt: read ? createdAt : null }],
        total: 1,
        unreadCount: read ? 0 : 1,
        scopedUnreadCount: read ? 0 : 1,
        page: 1,
        pageSize: 10,
        groups: ["ops"],
      }),
    ),
    api.post("/api/notifications/{id}/read", async ({ response }) => {
      await committed.promise;
      read = true;
      return response(200).json({ unreadCount: 0 });
    }),
  );
  const { sheet, router } = await openBell();
  const title = "Webhook 投递异常 (#event-1)";
  await within(sheet).findByText(notification.title);
  const getRef = expectNamedControls([title], sheet);
  await performAgentAction({ ref: getRef(title), action: "press" });
  await waitFor(() => expect(requestPaths("POST")).toEqual(["/api/notifications/event-1/read"]));
  expect(router.state.location.href).toBe("/");
  committed.resolve();
  await waitFor(() => expect(router.state.location.href).toBe(actionUrl));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("marks only the selected Notification Topic group read in the unread drawer", async () => {
  let read = false;
  server.use(
    api.get("/api/notifications", ({ response, request }) => {
      const params = new URL(request.url).searchParams;
      const group = params.get("group");
      const hidden =
        (read && params.get("unreadOnly") === "true" && group === "ops") || group === "agent";
      const scopedUnreadCount = group === "agent" ? 0 : read ? 0 : 1;
      return response(200).json({
        items: hidden ? [] : [{ ...notification, readAt: read ? createdAt : null }],
        total: hidden ? 0 : 1,
        unreadCount: read ? 0 : 1,
        scopedUnreadCount,
        page: 1,
        pageSize: 10,
        groups: ["ops", "agent", "approval"],
      });
    }),
    api.post("/api/notifications/read-all", ({ response }) => {
      read = true;
      return response(200).json({ markedCount: 1, unreadCount: 0 });
    }),
  );
  const { sheet } = await openBell();
  await within(sheet).findByText(notification.title);
  const ref = expectNamedControls(["阅读状态", "主题分组", "全部标为已读"], sheet);
  await performAgentAction({ ref: ref("阅读状态"), action: "setValue", args: ["未读"] });
  await within(sheet).findByText(notification.title);
  const options = await agent.query({ within: "主题分组" });
  expect(options).toMatchObject([
    {
      items: [
        { label: "全部分组" },
        { value: "ops", label: "运维" },
        { value: "agent", label: "智能体" },
        { value: "approval", label: "审批" },
      ],
    },
  ]);
  await performAgentAction({
    ref: expectNamedControls(["主题分组"], sheet)("主题分组"),
    action: "setOpen",
    args: [true],
  });
  await performAgentAction({
    ref: expectNamedControls(["主题分组"], sheet)("主题分组"),
    action: "setValue",
    args: ["智能体"],
  });
  await within(sheet).findByText("暂无未读通知");
  expect(
    within(sheet)
      .getByRole("button", { name: "将智能体通知全部标为已读" })
      .hasAttribute("disabled"),
  ).toBe(true);
  await performAgentAction({
    ref: expectNamedControls(["主题分组"], sheet)("主题分组"),
    action: "setOpen",
    args: [true],
  });
  await performAgentAction({
    ref: expectNamedControls(["主题分组"], sheet)("主题分组"),
    action: "setValue",
    args: ["运维"],
  });
  await within(sheet).findByText(notification.title);
  const mark = "将运维通知全部标为已读";
  await performAgentAction({ ref: expectNamedControls([mark], sheet)(mark), action: "press" });
  await within(sheet).findByText("暂无未读通知");
  expect(requestPaths("POST")).toEqual(["/api/notifications/read-all?group=ops"]);
});

it("links the drawer footer to the full Notification history", async () => {
  const { sheet } = await openBell();
  const history = within(sheet).getByRole("link", { name: "查看全部通知" });
  expect(history.getAttribute("href")).toBe("/notifications");
});

it("searches Notification history across pages by keyword, unread state and group", async () => {
  const queries: URLSearchParams[] = [];
  server.use(
    api.get("/api/notifications", ({ response, request }) => {
      const query = new URL(request.url).searchParams;
      queries.push(query);
      const page = Number(query.get("page"));
      return response(200).json({
        items: [{ ...notification, title: page === 2 ? "Webhook 恢复失败" : notification.title }],
        total: 21,
        unreadCount: 21,
        scopedUnreadCount: 21,
        page,
        pageSize: 20,
        groups: ["ops"],
      });
    }),
  );
  await renderAgentRoute(History, "/notifications", []);
  await screen.findByText(notification.title);
  const search = "搜索标题或正文";
  const ref = expectNamedControls([search, "阅读状态", "主题分组", "全部标为已读"]);
  await performAgentAction({ ref: ref(search), action: "setValue", args: ["Webhook"] });
  await waitFor(() => expect(queries.at(-1)?.get("keyword")).toBe("Webhook"));
  await screen.findByText(notification.title);
  await chooseAgentFilter("阅读状态", "未读", "unread");
  await waitFor(() => expect(queries.at(-1)?.get("readStatus")).toBe("unread"));
  await screen.findByText(notification.title);
  await chooseAgentFilter("主题分组", "运维", "ops");
  await waitFor(() => expect(queries.at(-1)?.get("group")).toBe("ops"));
  await screen.findByText(notification.title);
  const next = expectNamedControls(["下一页", "将运维通知全部标为已读"]);
  await performAgentAction({ ref: next("下一页"), action: "press" });
  await screen.findByText("Webhook 恢复失败");
  expect(Object.fromEntries(queries.at(-1)!)).toEqual({
    page: "2",
    pageSize: "20",
    keyword: "Webhook",
    readStatus: "unread",
    group: "ops",
  });
});

it("updates the open drawer and badge after another tab marks a Notification read", async () => {
  let readAt: string | null = null;
  server.use(
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items: [{ ...notification, readAt }],
        total: 1,
        unreadCount: readAt ? 0 : 1,
        scopedUnreadCount: readAt ? 0 : 1,
        page: 1,
        pageSize: 10,
        groups: ["ops"],
      }),
    ),
  );
  const { sheet } = await openBell();
  await within(sheet).findByText(notification.title);
  readAt = createdAt;
  push("notification.read", { notificationId: "event-1", all: false, unreadCount: 0 });
  await within(sheet).findByText("已读");
  await waitFor(() => expect(screen.queryByTestId("notice-unread-badge")).toBeNull());
  expect(requestPaths("POST")).toEqual([]);
});

it("refreshes the Export Center but shows only the Notification toast for a completed Export Job", async () => {
  let activeCount = 1;
  server.use(
    api.get("/api/exports", ({ response }) =>
      response(200).json({
        items: [],
        total: 0,
        activeCount,
        page: 1,
        pageSize: 1,
        syncExportMaxRows: 5000,
      }),
    ),
  );
  const route = createRoute({
    getParentRoute: createRootRoute,
    path: "/",
    component: () => (
      <>
        <RealtimeProvider sessionId="exporter" />
        <HeaderExportCenter open={false} onOpenChange={() => {}} />
      </>
    ),
  });
  await renderAgentRoute(route, "/", []);
  await screen.findByRole("button", { name: "我的导出记录（1 个任务进行中）" });
  activeCount = 0;
  push("notification.created", {
    notificationId: "export-3",
    topicKey: "task.export",
    severity: "info",
    title: "导出任务「report.xlsx」已完成",
    silent: false,
  });
  push("export.completed", {
    jobId: "3",
    fileName: "report.xlsx",
    downloadUrl: "/api/exports/3/download",
    completedAt: createdAt,
  });
  await screen.findByRole("button", { name: "我的导出记录" });
  expectNamedControls(["我的导出记录"]);
  expect(await screen.findByText("新通知：导出任务「report.xlsx」已完成")).toBeDefined();
  expect(screen.getAllByText(/report\.xlsx/)).toHaveLength(1);
});

it("refreshes silent Notifications without a toast and announces the next non-silent event", async () => {
  let items = [notification];
  server.use(
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items,
        total: items.length,
        unreadCount: items.length,
        scopedUnreadCount: items.length,
        page: 1,
        pageSize: 10,
        groups: ["ops"],
      }),
    ),
  );
  const { sheet } = await openBell();
  const receive = (id: string, title: string, silent: boolean) => {
    const item = { ...notification, id, title };
    items = [item, ...items];
    push("notification.created", {
      notificationId: id,
      topicKey: item.topicKey,
      severity: item.severity,
      title,
      silent,
    });
  };
  receive("event-2", "静默告警", true);
  await within(sheet).findByText("静默告警");
  expect(screen.queryByText("新通知：静默告警")).toBeNull();
  receive("event-3", "再次告警", false);
  expect(await screen.findByText("新通知：再次告警")).toBeDefined();
  await waitFor(() => expect(screen.getByTestId("notice-unread-badge").textContent).toBe("3"));
});

it("shows only unread Notification and Notice summaries in the workbench and opens their details", async () => {
  const unread = new Set<string>();
  server.use(
    api.get("/api/notices/inbox", ({ response, request }) => {
      if (new URL(request.url).searchParams.get("unreadOnly") === "true") unread.add("notices");
      return response(200).json({
        items: [notice],
        total: 1,
        unreadCount: 1,
        page: 1,
        pageSize: 3,
      });
    }),
    api.get("/api/notifications", ({ response, request }) => {
      if (new URL(request.url).searchParams.get("unreadOnly") === "true")
        unread.add("notifications");
      return response(200).json({
        items: [notification],
        total: 1,
        unreadCount: 1,
        scopedUnreadCount: 1,
        page: 1,
        pageSize: 3,
        groups: ["ops"],
      });
    }),
    api.get("/api/notifications/{id}", ({ response }) =>
      response(200).json({ ...notification, body: "投递详情" }),
    ),
  );
  const page = createRoute({
    getParentRoute: createRootRoute,
    path: "/",
    component: UnreadSummaryCard,
  });
  await renderAgentRoute(page, "/", []);
  await screen.findByText(notice.title);
  await screen.findByText(notification.title);
  expect(unread).toEqual(new Set(["notifications", "notices"]));
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.queryByRole("button", { name: /标记已读|下一页/ })).toBeNull();
  const title = "Webhook 投递异常 (#event-1)";
  const ref = expectNamedControls([title, "周末维护 (#7)"]);
  await performAgentAction({ ref: ref(title), action: "press" });
  expect(await screen.findByText("投递详情")).toBeDefined();
});

it("keeps unread Notice pagination and read receipts in the Notices tab", async () => {
  let read = false;
  server.use(
    api.get("/api/notices/inbox", ({ request, response }) => {
      const params = new URL(request.url).searchParams;
      const page = Number(params.get("page"));
      const pageSize = Number(params.get("pageSize"));
      const unreadOnly = params.get("unreadOnly") === "true";
      const total = read && unreadOnly ? 6 : 7;
      const items = Array.from({ length: total }, (_, i) =>
        i === 6 ? notice : { ...notice, id: i + 1, title: "公告 " + (i + 1) },
      );
      return response(200).json({
        items: items.slice((page - 1) * pageSize, page * pageSize),
        page,
        pageSize,
        total,
        unreadCount: read ? 6 : 7,
      });
    }),
    api.post("/api/notices/inbox/{id}/read", async ({ request, response }) => {
      read = (await request.json()).publicationNumber === 1;
      return response(200).json({
        noticeId: 7,
        read: true,
        publicationNumber: 1,
        readAt: createdAt,
        unreadCount: 6,
      });
    }),
  );
  const { sheet } = await openBell(8);
  await performAgentAction({
    ref: expectNamedControls(["通知分区"], sheet)("通知分区"),
    action: "setValue",
    args: ["公告"],
  });
  await within(sheet).findByText("公告 1");
  const ref = expectNamedControls(["筛选公告"], sheet);
  await performAgentAction({ ref: ref("筛选公告"), action: "setValue", args: ["仅看未读"] });
  await within(sheet).findByText("公告 1");
  await performAgentAction({
    ref: expectNamedControls(["下一页"], sheet)("下一页"),
    action: "press",
  });
  await within(sheet).findByText(notice.title);
  const mark = "标记已读 周末维护 (#7)";
  await performAgentAction({ ref: expectNamedControls([mark], sheet)(mark), action: "press" });
  await within(sheet).findByText("公告 1");
  expect(requestPaths("POST")).toEqual(["/api/notices/inbox/7/read"]);
  expect(within(sheet).queryByRole("button", { name: "下一页" })).toBeNull();
});

it("keeps Notification details readable without read actions during Impersonation", async () => {
  server.use(
    api.get("/api/notifications/{id}", ({ response }) =>
      response(200).json({ ...notification, body: "只读详情" }),
    ),
  );
  const { sheet } = await openBell(1, true);
  await within(sheet).findByText(notification.title);
  expect(within(sheet).queryByRole("tab", { name: "待审批" })).toBeNull();
  expect(within(sheet).queryByRole("button", { name: "全部标为已读" })).toBeNull();
  const title = "Webhook 投递异常 (#event-1)";
  await performAgentAction({ ref: expectNamedControls([title], sheet)(title), action: "press" });
  await screen.findByText("只读详情");
  expect(screen.queryByRole("button", { name: "标记为已读" })).toBeNull();
  expect(requestPaths("POST")).toEqual([]);
});

it.each(["workbench", "Notification Center"])(
  "keeps Notices read-only in the %s during Impersonation",
  async (entry) => {
    server.use(
      api.get("/api/notices/inbox", ({ response }) =>
        response(200).json({
          items: [notice],
          total: 1,
          unreadCount: 1,
          page: 1,
          pageSize: 1,
        }),
      ),
      api.get("/api/notices/inbox/{id}", ({ response }) =>
        response(200).json({
          ...notice,
          content: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "维护详情" }] }],
          },
        }),
      ),
    );
    if (entry === "workbench") {
      const page = createRoute({
        getParentRoute: createRootRoute,
        path: "/",
        component: () => <UnreadSummaryCard readOnly />,
      });
      await renderAgentRoute(page, "/", []);
    } else {
      const { sheet } = await openBell(2, true);
      await performAgentAction({
        ref: expectNamedControls(["通知分区"], sheet)("通知分区"),
        action: "setValue",
        args: ["公告"],
      });
    }
    const title = "周末维护 (#7)";
    await screen.findByRole("button", { name: title });
    expect(screen.queryByRole("button", { name: /标记已读/ })).toBeNull();
    await performAgentAction({ ref: expectNamedControls([title])(title), action: "press" });
    const detail = await screen.findByRole("dialog", { name: notice.title });
    expect(within(detail).queryByRole("button", { name: "标记为已读" })).toBeNull();
    expect(requestPaths("POST")).toEqual([]);
  },
);

it("navigates linked Notifications without sending a read receipt during Impersonation", async () => {
  const actionUrl = "/?tab=deliveries";
  server.use(
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items: [{ ...notification, actionUrl }],
        groups: ["ops"],
        total: 1,
        unreadCount: 1,
        scopedUnreadCount: 1,
        page: 1,
        pageSize: 1,
      }),
    ),
    api.post("/api/notifications/{id}/read", () =>
      Response.json({ message: "Forbidden" }, { status: 403 }),
    ),
  );
  const { sheet, router } = await openBell(1, true);
  const title = "Webhook 投递异常 (#event-1)";
  await within(sheet).findByRole("button", { name: title });
  await performAgentAction({ ref: expectNamedControls([title], sheet)(title), action: "press" });
  await waitFor(() => expect(router.state.location.href).toBe(actionUrl));
  expect(requestPaths("POST")).toEqual([]);
});
