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
import { Toaster } from "@tenson/ui/components/toast";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, vi } from "vitest";

import { UnsavedChangesProvider } from "@/components/form/unsaved-changes";
import {
  DirectorySidebar,
  useDictionaryDirectory,
} from "@/components/system/dictionaries/directory-sidebar";
import en from "@/i18n/messages/en-US";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";
import { Route } from "@/routes/_dashboard/system/dictionaries";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));
afterEach(cleanup);

it.each([
  { scenario: "the previous search excludes it", search: "keyword=team&", pageSize: 100 },
  { scenario: "it belongs to the next page", search: "", pageSize: 1 },
])("selects the created Dictionary when $scenario", async ({ search, pageSize }) => {
  const previous = {
    id: 1,
    code: "team",
    name: "Team",
    translations: {},
    status: "active" as const,
    remark: null,
    itemCount: 0,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
  const created = { ...previous, id: 42, code: "region", name: "Region" };
  const dictionaries = [previous];
  server.use(
    api.get("/api/dictionaries", ({ request, response }) => {
      const keyword = new URL(request.url).searchParams.get("keyword") ?? "";
      const items = dictionaries.filter((item) => item.code.includes(keyword));
      return response(200).json({
        page: 1,
        pageSize,
        total: items.length,
        items: items.slice(0, pageSize),
      });
    }),
    api.post("/api/dictionaries", ({ response }) => {
      dictionaries.push(created);
      return response(201).json(created);
    }),
    api.get("/api/dictionaries/{typeId}/items", ({ response }) =>
      response(200).json({ items: [] }),
    ),
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({ code: String(params.code), items: [] }),
    ),
  );
  const authz: AuthzMe = {
    userId: "editor",
    deptId: 1,
    deptName: "HQ",
    deptPath: "1",
    roleCodes: [],
    permissions: [PERMISSIONS.SYSTEM_DICT_LIST, PERMISSIONS.SYSTEM_DICT_CREATE],
    dataScopes: [],
    isSuperAdmin: false,
  };
  const root = createRootRoute();
  const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
  const page = Route.update({
    path: "/system/dictionaries",
    getParentRoute: () => dashboard,
  } as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    history: createMemoryHistory({
      initialEntries: [`/system/dictionaries?${search}typeId=1`],
    }),
    routeTree: root.addChildren([dashboard.addChildren([page])]),
    context: {
      authz,
      regional: { locale: "en-US", timezone: "UTC", messages: en },
      publicSettings: publicSettingsDefaults,
    },
  });
  const client = new QueryClient();
  const unbind = bindTestRegionalPreferences();
  try {
    render(
      <QueryClientProvider client={client}>
        <AuthzProvider initialAuthz={authz}>
          <IntlProvider locale="en-US" messages={en} timeZone="UTC">
            <RouterProvider router={router} InnerWrap={UnsavedChangesProvider} />
            <Toaster />
          </IntlProvider>
        </AuthzProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: previous.name });
    fireEvent.click(screen.getByRole("button", { name: en.system.dictionaries.create }));
    fireEvent.input(screen.getByRole("textbox", { name: en.system.dictionaries.code }), {
      target: { value: created.code },
    });
    fireEvent.input(screen.getByRole("textbox", { name: en.dictionaryTranslations.defaultName }), {
      target: { value: created.name },
    });
    fireEvent.click(screen.getByRole("button", { name: en.system.dictionaries.save }));
    await screen.findByRole("heading", { name: created.name });
    expect(await screen.findByRole("button", { name: /Region/, current: true })).toBeDefined();
    expect(router.state.location.search).toMatchObject({ typeId: created.id });
  } finally {
    client.clear();
    unbind();
  }
});

function LinkedDirectory() {
  const directory = useDictionaryDirectory("team", 2);
  return <DirectorySidebar directory={directory} updateKeyword={vi.fn()} onSelect={vi.fn()} />;
}

it("loads only the requested Dictionary page and selects a deep link after loading more", async () => {
  const pages: string[] = [];
  server.use(
    api.get("/api/dictionaries", ({ request, response }) => {
      const params = new URL(request.url).searchParams;
      const page = Number(params.get("page"));
      pages.push(params.get("keyword") + "-" + page);
      return response(200).json({
        page,
        pageSize: 1,
        total: 2,
        items: [
          {
            id: page,
            code: "team" + page,
            name: "Team " + page,
            translations: {},
            status: "active",
            remark: null,
            itemCount: 0,
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          },
        ],
      });
    }),
  );
  const unbind = bindTestRegionalPreferences();
  const client = new QueryClient();
  try {
    render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en-US" messages={en} timeZone="UTC">
          <LinkedDirectory />
        </IntlProvider>
      </QueryClientProvider>,
    );
    const first = await screen.findByRole("button", { name: /Team 1/ });
    expect(first.hasAttribute("aria-current")).toBe(false);
    expect(pages).toEqual(["team-1"]);
    const more = { name: en.system.dictionaries.loadMore };
    fireEvent.click(screen.getByRole("button", more));
    const second = await screen.findByRole("button", { name: /Team 2/ });
    expect(second.getAttribute("aria-current")).toBe("true");
    expect(first.isConnected).toBe(true);
    expect(screen.queryByRole("button", more)).toBeNull();
    expect(pages).toEqual(["team-1", "team-2"]);
  } finally {
    client.clear();
    unbind();
  }
});
