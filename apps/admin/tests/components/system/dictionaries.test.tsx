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
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { UnsavedChangesProvider } from "@/components/form/unsaved-changes";
import en from "@/i18n/messages/en-US";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";
import { Route } from "@/routes/_dashboard/system/dictionaries";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));
const agent = createAgent();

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
  const router = renderDictionaries(search + "typeId=1");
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
});

it("distinguishes Dictionary Items by value even when their labels are identical", async () => {
  const common = {
    translations: {},
    status: "active" as const,
    remark: null,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
  server.use(
    api.get("/api/dictionaries", ({ response }) =>
      response(200).json({
        items: [{ ...common, id: 1, code: "region", name: "Region", itemCount: 2 }],
        page: 1,
        pageSize: 100,
        total: 1,
      }),
    ),
    api.get("/api/dictionaries/{typeId}/items", ({ response }) =>
      response(200).json({
        items: ["north", "south"].map((value, index) => ({
          ...common,
          id: index + 1,
          dictTypeId: 1,
          label: "Office",
          value,
          tagVariant: "default" as const,
          sortOrder: index,
          isDefault: false,
        })),
      }),
    ),
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({ code: String(params.code), items: [] }),
    ),
  );
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  onTestFinished(() => write.mockRestore());
  renderDictionaries("typeId=1", [PERMISSIONS.SYSTEM_DICT_UPDATE, PERMISSIONS.SYSTEM_DICT_DELETE]);
  await screen.findByText("south");
  const controls = agent.snapshot().filter((entry) => !entry.offPage);
  const labels = controls.map((entry) => entry.label);
  expect(
    controls.filter(
      (entry) => entry.component === "button" && entry.label === "Copy dictionary code",
    ),
  ).toHaveLength(1);
  for (const value of ["north", "south"]) {
    for (const action of ["Copy value", "Edit", "Actions for"]) {
      const label = `${action} ${value}`;
      expect(
        labels.filter((name) => name === label),
        label,
      ).toHaveLength(1);
    }
  }
  await act(async () => {
    const result = await agent.act({
      steps: [
        { ref: "Copy dictionary code", action: "press" },
        { ref: "Copy value south", action: "press" },
      ],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(write.mock.calls).toEqual([["region"], ["south"]]);
});

function renderDictionaries(search: string, extra: AuthzMe["permissions"] = []) {
  const authz: AuthzMe = {
    userId: "editor",
    deptId: 1,
    deptName: "HQ",
    deptPath: "1",
    roleCodes: [],
    permissions: [PERMISSIONS.SYSTEM_DICT_LIST, PERMISSIONS.SYSTEM_DICT_CREATE, ...extra],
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
      initialEntries: [`/system/dictionaries?${search}`],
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
  onTestFinished(() => {
    client.clear();
    unbind();
  });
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
  return router;
}

it("auto-loads a deep-linked Dictionary on page two and requests only its items", async () => {
  const itemPaths: string[] = [];
  const pages: string[] = [];
  server.use(
    api.get("/api/dictionaries", ({ request, response }) => {
      const params = new URL(request.url).searchParams;
      const page = Number(params.get("page"));
      pages.push(params.get("keyword") + "-" + page);
      return response(200).json({
        page,
        pageSize: 1,
        total: 3,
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
    api.get("/api/dictionaries/{typeId}/items", ({ request, response }) => {
      itemPaths.push(new URL(request.url).pathname);
      return response(200).json({ items: [] });
    }),
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({ code: String(params.code), items: [] }),
    ),
  );
  renderDictionaries("keyword=team&typeId=2");
  const target = await screen.findByRole("button", { name: /Team 2/, current: true });
  expect(target.getAttribute("aria-current")).toBe("true");
  await waitFor(() => expect(itemPaths).toEqual(["/api/dictionaries/2/items"]));
  expect(pages).toEqual(["team-1", "team-2"]);

  const more = { name: en.system.dictionaries.loadMore };
  fireEvent.click(screen.getByRole("button", more));
  await screen.findByRole("button", { name: /Team 3/ });
  expect(target.isConnected).toBe(true);
  expect(screen.queryByRole("button", more)).toBeNull();
  expect(pages).toEqual(["team-1", "team-2", "team-3"]);
  expect(itemPaths).toEqual(["/api/dictionaries/2/items"]);
});
