// @vitest-environment happy-dom
import { createRootRoute, createRoute } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { AccountView } from "@/routes/_dashboard/account";

import { performAgentAction } from "../../support/agent-confirmation";
import { expectNamedControls, renderAgentRoute } from "../../support/agent-route-harness";

const { api, server, requestPaths } = await vi.hoisted(() => import("../../support/api-server"));
const path = "/api/me/notification-preferences";
const channels = [
  { key: "in_app", label: "站内通知", enabled: true },
  { key: "email", label: "邮件", enabled: true },
];
const enabled = channels.map(({ key }) => ({ key, enabled: true, effective: true }));
const preferences: ApiComponents["schemas"]["NotificationPreferences"] = {
  channels,
  groups: [
    {
      key: "ops",
      topics: [
        {
          key: "ops.webhook_health",
          label: "Webhook 健康告警",
          description: "投递异常提醒",
          mandatory: false,
          channels: enabled,
        },
      ],
    },
    {
      key: "security",
      topics: [
        {
          key: "security.critical",
          label: "重要安全通知",
          description: "合规提醒",
          mandatory: true,
          channels: enabled,
        },
      ],
    },
  ],
  timezone: "Asia/Shanghai",
  usesDefaultTimezone: true,
  quietHoursEnabled: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "08:00",
};

async function openPreferences(impersonatedBy: string | null = null) {
  server.use(api.get(path, ({ response }) => response(200).json(preferences)));
  const select = vi.fn();
  const route = createRoute({
    getParentRoute: createRootRoute,
    path: "/account",
    component: () => (
      <AccountView
        publicSettings={{ passwordMinLength: 8 }}
        searchTab="notifications"
        session={{
          userId: "u1",
          username: "reader",
          name: "Reader",
          email: "reader@example.test",
          deptId: 1,
          departmentName: "HQ",
          phoneMasked: null,
          hasPhone: false,
          sessionId: "s1",
          roleNames: [],
          locale: "zh-CN",
          timezone: null,
          createdAt: "2026-01-01T00:00:00Z",
          impersonatedBy,
        }}
        onSelectTab={select}
      />
    ),
  });
  await renderAgentRoute(route, "/account", []);
  await screen.findByRole("tab", { name: "通知偏好", selected: true });
  await screen.findByText("Webhook 健康告警");
  return select;
}

it("saves channel, topic and quiet hours changes while mandatory alerts stay locked", async () => {
  let body: unknown;
  server.use(
    api.patch(path, async ({ request, response }) => {
      body = await request.json();
      return response(200).json(preferences);
    }),
  );
  await openPreferences();
  const ref = expectNamedControls([
    "全部邮件",
    "Webhook 健康告警 · 站内通知",
    "重要安全通知 · 邮件",
    "每日静音",
  ]);
  await performAgentAction({
    ref: ref("Webhook 健康告警 · 站内通知"),
    action: "setChecked",
    args: [false],
  });
  await performAgentAction({ ref: ref("全部邮件"), action: "setChecked", args: [false] });
  const locked = screen.getByRole("switch", { name: "重要安全通知 · 邮件", checked: true });
  expect(locked.hasAttribute("disabled")).toBe(true);
  await performAgentAction({ ref: ref("每日静音"), action: "setChecked", args: [true] });
  const times = expectNamedControls(["开始时间", "结束时间", "保存通知偏好"]);
  await performAgentAction({ ref: times("开始时间"), action: "setValue", args: ["23:30"] });
  await performAgentAction({ ref: times("保存通知偏好"), action: "press" });
  await waitFor(() =>
    expect(body).toMatchObject({
      channelOverrides: { email: false },
      topicOverrides: { "ops.webhook_health": { in_app: false } },
      quietHoursEnabled: true,
      quietHoursStart: "23:30",
    }),
  );
  expect(body).not.toHaveProperty(["topicOverrides", "security.critical"]);
  expect(requestPaths("PATCH")).toEqual([path]);
});

it("shows the default Time Zone and links to the account's regional preferences", async () => {
  const select = await openPreferences();
  expect(screen.getByText(/使用系统默认时区 Asia\/Shanghai/)).toBeDefined();
  const regional = "前往偏好设置固定时区";
  const ref = expectNamedControls([regional]);
  await performAgentAction({ ref: ref(regional), action: "press" });
  expect(select).toHaveBeenCalledWith("preferences");
});

it("explains that notification preferences are read-only during Impersonation", async () => {
  await openPreferences("operator");
  expect(screen.getByText(/模拟登录期间.*通知偏好.*只读/)).toBeDefined();
  for (const control of screen.getAllByRole("switch"))
    expect(control.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("button", { name: "保存通知偏好" })).toBeNull();
  expect(requestPaths("PATCH")).toEqual([]);
});
