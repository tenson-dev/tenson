// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en-US";
import { AdminPreferencesProvider } from "@/i18n/preferences-provider";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";
import { Route } from "@/routes/_dashboard/system/users";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderUsers(permissions: AuthzMe["permissions"]) {
  const session = { userId: "viewer", sessionId: "test", impersonatedBy: null };
  const authz: AuthzMe = {
    userId: session.userId,
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: [],
    permissions: [PERMISSIONS.SYSTEM_USER_LIST, ...permissions],
    dataScopes: [],
  };
  const context = { session, publicSettings: { passwordMinLength: 8 } };
  const root = createRootRouteWithContext<typeof context>()();
  const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
  const users = createRoute({
    getParentRoute: () => dashboard,
    path: "/system/users",
    component: Route.options.component,
    validateSearch: Route.options.validateSearch,
  });
  const router = createRouter({
    context,
    history: createMemoryHistory({ initialEntries: ["/system/users"] }),
    routeTree: root.addChildren([dashboard.addChildren([users])]),
  });
  vi.spyOn(Route, "useRouteContext").mockImplementation(() => users.useRouteContext());
  vi.spyOn(Route, "useSearch").mockImplementation(() => users.useSearch());
  server.use(
    api.get("/api/departments", ({ response }) => response(200).json({ items: [] })),
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({ code: String(params.code), items: [] }),
    ),
    api.get("/api/users", ({ response }) =>
      response(200).json({ items: [], total: 0, page: 1, pageSize: 10 }),
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AuthzProvider initialAuthz={authz}>
        <RouterProvider
          router={router}
          InnerWrap={({ children }) => (
            <AdminPreferencesProvider
              initial={{
                messages: en,
                locale: "en-US",
                timezone: "UTC",
                defaultTimezone: "UTC",
                timezonePreference: "UTC",
                authenticated: true,
                impersonating: false,
              }}
            >
              {() => children}
            </AdminPreferencesProvider>
          )}
        />
      </AuthzProvider>
    </QueryClientProvider>,
  );
}

const paths = () => calls.map((request) => new URL(request.url).pathname);

it("skips Role options for a read-only User list", async () => {
  renderUsers([]);
  await waitFor(() => expect(paths()).toContain("/api/users"));
  expect(paths()).not.toContain("/api/roles/options");
});

it.each([PERMISSIONS.SYSTEM_USER_CREATE, PERMISSIONS.SYSTEM_USER_UPDATE])(
  "shows a retryable Role lookup failure with %s",
  async (permission) => {
    let failed = true;
    server.use(
      api.get("/api/roles/options", ({ response }) =>
        failed ? new Response(null, { status: 503 }) : response(200).json({ items: [] }),
      ),
    );
    renderUsers([permission]);
    await screen.findByText(en.system.roles.loadFailed);
    failed = false;
    fireEvent.click(screen.getByRole("button", { name: en.shell.retry }));
    await waitFor(() => expect(screen.queryByText(en.system.roles.loadFailed)).toBeNull());
    expect(paths().filter((path) => path === "/api/roles/options")).toHaveLength(2);
  },
);
