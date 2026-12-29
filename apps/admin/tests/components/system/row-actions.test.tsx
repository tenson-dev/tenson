// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { publicSettingsDefaults } from "@tenson/shared/settings";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import en from "@/i18n/messages/en-US";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";
import { Route as Departments } from "@/routes/_dashboard/system/departments";
import { Route as Notices } from "@/routes/_dashboard/system/notices";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));
afterEach(cleanup);

async function showPage(path: "/system/departments" | "/system/notices") {
  server.use(
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({ code: String(params.code), items: [] }),
    ),
  );
  const root = createRootRoute();
  const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
  const departments = Departments.update({
    path: "/system/departments",
    getParentRoute: () => dashboard,
  } as Parameters<typeof Departments.update>[0]);
  const notices = Notices.update({
    path: "/system/notices",
    getParentRoute: () => dashboard,
  } as Parameters<typeof Notices.update>[0]);
  const authz: AuthzMe = {
    userId: "operator",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    roleCodes: [],
    dataScopes: [],
    isSuperAdmin: false,
    permissions: [
      PERMISSIONS.SYSTEM_DEPT_LIST,
      PERMISSIONS.SYSTEM_DEPT_CREATE,
      PERMISSIONS.SYSTEM_DEPT_UPDATE,
      PERMISSIONS.SYSTEM_NOTICE_LIST,
    ],
  };
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    context: {
      authz,
      regional: { locale: "en-US", timezone: "UTC", messages: en },
      publicSettings: publicSettingsDefaults,
    },
    routeTree: root.addChildren([dashboard.addChildren([departments, notices])]),
  });
  await router.load();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  onTestFinished(bindTestRegionalPreferences());
  onTestFinished(() => client.clear());
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <UiLocaleProvider locale="en-US">
          <AuthzProvider initialAuthz={authz}>
            <RouterProvider router={router} />
          </AuthzProvider>
        </UiLocaleProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  return createAgent();
}

it("collapses only the named Department branch and exposes its new action in the snapshot", async () => {
  const items = [
    { id: 1, parentId: null, path: "1", name: "HQ" },
    { id: 2, parentId: 1, path: "1.2", name: "Sales" },
    { id: 3, parentId: 1, path: "1.3", name: "Sales" },
    { id: 4, parentId: 2, path: "1.2.4", name: "North" },
    { id: 5, parentId: 3, path: "1.3.5", name: "South" },
  ].map((dept) => ({
    ...dept,
    isRoot: dept.parentId === null,
    sortOrder: dept.id,
    status: "active" as const,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  }));
  server.use(api.get("/api/departments", ({ response }) => response(200).json({ items })));
  const agent = await showPage("/system/departments");
  await screen.findByText("South");
  const labels = () =>
    agent
      .snapshot()
      .filter((item) => !item.offPage)
      .map((item) => item.label);
  const initial = labels();
  for (const id of [2, 3]) {
    for (const action of ["Edit", "Collapse", "Actions for"]) {
      const label = `${action} Sales (#${id})`;
      expect(
        initial.filter((name) => name === label),
        label,
      ).toHaveLength(1);
    }
  }
  await act(async () => {
    const result = await agent.act({ steps: [{ ref: "Collapse Sales (#3)", action: "press" }] });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(screen.getByText("North")).toBeTruthy();
  expect(screen.queryByText("South")).toBeNull();
  expect(labels()).toContain("Collapse Sales (#2)");
  expect(labels()).toContain("Expand Sales (#3)");
});

it("distinguishes two published Notices with identical titles and reader counts", async () => {
  const items = [7, 8].map((id) => ({
    id,
    title: "Holiday",
    noticeType: "notice" as const,
    content: { type: "doc" as const },
    status: "published" as const,
    publicationNumber: 1,
    publishedBy: "operator",
    publishedByName: "Chen",
    publishedByArchived: false,
    publishedAt: "2026-12-01T00:00:00Z",
    revokedBy: null,
    revokedByName: null,
    revokedByArchived: false,
    revokedAt: null,
    createdBy: "operator",
    createdByName: "Chen",
    createdByArchived: false,
    readCount: 0,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  }));
  server.use(
    api.get("/api/notices", ({ response }) =>
      response(200).json({ items, page: 1, pageSize: 20, total: 2 }),
    ),
  );
  const agent = await showPage("/system/notices");
  await screen.findAllByText("Holiday");
  const labels = agent
    .snapshot()
    .filter((item) => !item.offPage)
    .map((item) => item.label);
  for (const id of [7, 8]) {
    const row = `Holiday (#${id})`;
    expect(screen.getByRole("button", { name: row })).toBeTruthy();
    for (const label of [`View ${row}`, `0 readers · ${row}`, `Actions for ${row}`]) {
      expect(
        labels.filter((name) => name === label),
        label,
      ).toHaveLength(1);
    }
  }
});
