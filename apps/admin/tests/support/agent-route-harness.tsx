import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import type { PermissionCode } from "@tenson/shared";
import { publicSettingsDefaults } from "@tenson/shared/settings";
import { Toaster } from "@tenson/ui/components/toast";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { cleanup, render, screen } from "@testing-library/react";
import { elementOf } from "@ui-sdk/react/observe";
import { IntlProvider } from "use-intl";
import { assert, expect, onTestFinished } from "vitest";

import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { agent, performAgentAction } from "./agent-confirmation";
import { api, server } from "./api-server";
import { catalogs } from "./locales";
import { bindTestRegionalPreferences } from "./regional-preferences";

export async function renderAgentRoute(
  route: AnyRoute,
  path: string,
  permissions: PermissionCode[],
  {
    locale = "zh-CN",
    departments,
  }: {
    locale?: keyof typeof catalogs;
    departments?: ApiComponents["schemas"]["DepartmentItem"][];
  } = {},
) {
  const messages = catalogs[locale];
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
  const active = { "zh-CN": "启用", "en-US": "Active", "ja-JP": "有効" };
  const timestamp = "2026-01-01T00:00:00.000Z";
  server.use(
    api.get("/api/departments", ({ response }) =>
      response(200).json({
        items: departments ?? [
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
            label: active[locale],
            labels: active,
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
      session: { userId: authz.userId, sessionId: "test", impersonatedBy: null },
      regional: { locale, timezone: "UTC", messages },
      publicSettings: publicSettingsDefaults,
    },
    routeTree: root.addChildren([dashboard.addChildren([page])]),
  });
  await router.load();
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale={locale} messages={messages} timeZone="UTC">
        <UiLocaleProvider locale={locale}>
          <AuthzProvider initialAuthz={authz}>
            <RouterProvider router={router} />
          </AuthzProvider>
          <Toaster />
        </UiLocaleProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  return router;
}

function visibleControls() {
  const snapshot = agent.snapshot();
  // SDK 对长页面只返回前 100 项，不能把截断结果当成完整页面。
  expect(
    snapshot.some((entry) => entry.component === "more"),
    "Snapshot is truncated",
  ).toBe(false);
  return snapshot.filter((entry) => !entry.offPage && entry.component !== "closed");
}

export async function openAgentForm(title: string, expected: string[]) {
  await performAgentAction({ ref: title, action: "press" });
  const dialog = await screen.findByRole("dialog", { name: title });
  return expectNamedControls(expected, dialog);
}

export function expectNamedControls(expected: string[], dialog?: HTMLElement) {
  const names = new Set<string>();
  // 背景控件与表单内的禁用控件都可能没有动作，按真实弹窗边界区分。
  const controls = visibleControls().filter(({ ref }) => {
    if (!dialog) return true;
    const element = elementOf(ref);
    assert.isOk(element, `Missing element for ${ref}`);
    return dialog.contains(element);
  });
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
