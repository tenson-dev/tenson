import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { PermissionCode } from "@tenson/shared";
import { publicSettingsDefaults } from "@tenson/shared/settings";
import { Toaster } from "@tenson/ui/components/toast";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { cleanup, render } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { assert, expect, onTestFinished } from "vitest";

import messages from "@/i18n/messages/zh-CN";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { agent, performAgentAction } from "./agent-confirmation";
import { api, server } from "./api-server";
import { bindTestRegionalPreferences } from "./regional-preferences";

export async function renderAgentRoute(
  route: AnyRoute,
  path: string,
  permissions: PermissionCode[],
) {
  const unbind = bindTestRegionalPreferences();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  onTestFinished(() => {
    cleanup();
    client.clear();
    unbind();
  });

  const authz: AuthzMe = {
    userId: "operator",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    roleCodes: [],
    dataScopes: [],
    isSuperAdmin: false,
    permissions,
  };
  const timestamp = "2026-01-01T00:00:00.000Z";
  server.use(
    api.get("/api/departments", ({ response }) =>
      response(200).json({
        items: [
          {
            id: 1,
            parentId: null,
            isRoot: true,
            name: "HQ",
            path: "1",
            sortOrder: 0,
            status: "active",
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      }),
    ),
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({
        code: params.code,
        items: [
          {
            value: "active",
            label: "启用",
            labels: { "zh-CN": "启用", "en-US": "Active", "ja-JP": "有効" },
            tagVariant: "success",
            sortOrder: 1,
            isDefault: true,
          },
        ],
      }),
    ),
  );
  const root = createRootRoute();
  const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
  const page = route.update({ path, getParentRoute: () => dashboard } as Parameters<
    typeof route.update
  >[0]);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    context: {
      authz,
      regional: { locale: "zh-CN", timezone: "UTC", messages },
      publicSettings: publicSettingsDefaults,
    },
    routeTree: root.addChildren([dashboard.addChildren([page])]),
  });
  await router.load();
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="zh-CN" messages={messages} timeZone="UTC">
        <UiLocaleProvider locale="zh-CN">
          <AuthzProvider initialAuthz={authz}>
            <RouterProvider router={router} />
          </AuthzProvider>
          <Toaster />
        </UiLocaleProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

export function expectNamedControls(expected: string[], scope: "page" | "form" = "page") {
  const snapshot = agent.snapshot();
  // SDK 对长页面只返回前 100 项，不能把截断结果当成完整页面。
  expect(
    snapshot.some((entry) => entry.component === "more"),
    "Snapshot is truncated",
  ).toBe(false);
  const names = new Set<string>();
  const controls = snapshot.filter(
    (entry) =>
      !entry.offPage &&
      entry.component !== "closed" &&
      // 弹窗打开后，SDK 仍列出不可操作的背景页面。列表检查保留所有禁用控件。
      (scope === "page" || entry.actions.length > 0),
  );
  for (const { label, component, ref, section } of controls) {
    const text = label?.trim();
    assert.isOk(text, `${component} ${ref} has no name`);
    const name = section ? `${section} > ${text}` : text;
    expect(names, `Duplicate name: ${name}`).not.toContain(name);
    names.add(name);
  }
  for (const label of expected) expect(names).toContain(label);

  // 完整标签可区分翻译字段。仅当多个分组有同名控件时，SDK 才提供 section。
  return (label: string, section?: string) => {
    const matches = controls.filter(
      (entry) => entry.label === label && (!entry.section || entry.section === section),
    );
    expect(matches, `Expected one control for ${section ?? ""} ${label}`).toHaveLength(1);
    return matches[0]!.ref;
  };
}

export async function chooseAgentFilter(label: string, option: string, value: string) {
  const filters = agent.snapshot().filter((entry) => !entry.offPage && entry.label === label);
  expect(filters, `Expected one filter: ${label}`).toHaveLength(1);
  const filter = filters[0]!;
  // 短列表由菜单直接选择，长列表的选项由弹层中的 Command 执行。
  if (filter.component === "popover") {
    await performAgentAction({ ref: filter.ref, action: "press" });
    const commands = agent
      .snapshot()
      .filter((entry) => !entry.offPage && entry.component === "command");
    expect(commands, `Expected one option search: ${label}`).toHaveLength(1);
    const command = commands[0]!;
    await performAgentAction({ ref: command.ref, action: "run", args: [value] });
  } else {
    await performAgentAction({ ref: filter.ref, action: "press", args: [option] });
  }
}
