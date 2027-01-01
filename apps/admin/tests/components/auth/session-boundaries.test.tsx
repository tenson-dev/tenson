// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { publicSettingsDefaults } from "@tenson/shared/settings";
import { Toaster } from "@tenson/ui/components/toast";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import en from "@/i18n/messages/en-US";
import { AdminPreferencesProvider } from "@/i18n/preferences-provider";
import type { AdminBootstrap } from "@/lib/auth/auth-bootstrap";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/layout/color-scheme";
import { Route as ChangePassword } from "@/routes/_auth/change-password";
import { Route as Setup } from "@/routes/_auth/mfa-setup";
import { Route as Dashboard } from "@/routes/_dashboard/route";

import { agent, confirmAgentAction, performAgentAction } from "../../support/agent-confirmation";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
afterEach(cleanup);
const root = createRootRoute();
const auth = createRoute({ getParentRoute: () => root, id: "_auth" });
const changePassword = ChangePassword.update({
  path: "/change-password",
  getParentRoute: () => auth,
} as Parameters<typeof ChangePassword.update>[0]);
const setup = Setup.update({
  path: "/mfa-setup",
  getParentRoute: () => auth,
} as Parameters<typeof Setup.update>[0]);
const login = createRoute({ getParentRoute: () => auth, path: "/login", component: () => "Login" });
const home = createRoute({ getParentRoute: () => root, path: "/", component: () => "Home" });
const dashboard = Dashboard.update({
  id: "_dashboard",
  getParentRoute: () => root,
} as Parameters<typeof Dashboard.update>[0]);
const page = createRoute({
  getParentRoute: () => dashboard,
  path: "/dashboard",
  component: () => "Dashboard",
});
const routeTree = root.addChildren([
  home,
  auth.addChildren([changePassword, setup, login]),
  dashboard.addChildren([page]),
]);
const restricted = ["/change-password", "/mfa-setup"] as const;
type Path = (typeof restricted)[number] | "/dashboard";
const writes = () => calls.filter((r) => r.method === "POST").map((r) => new URL(r.url).pathname);

const session: AdminBootstrap = {
  userId: "alice",
  sessionId: "as-alice",
  name: "Alice",
  username: "alice",
  email: "alice@example.test",
  deptId: 1,
  impersonatedBy: "operator",
  departmentName: "HQ",
  roleNames: [],
  phoneMasked: null,
  hasPhone: false,
  locale: "en-US",
  timezone: "UTC",
  createdAt: "2026-01-01T00:00:00Z",
  authz: {
    userId: "alice",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  },
};

async function show(path: Path) {
  const bootstrap =
    path === "/dashboard"
      ? { status: "ok", data: session }
      : {
          status: path === "/change-password" ? "password-change-required" : "mfa-setup-required",
          action: "stopImpersonation",
        };
  const regional = {
    messages: en,
    locale: "en-US",
    timezone: "UTC",
    defaultTimezone: "UTC",
    timezonePreference: "UTC",
    authenticated: true,
    impersonating: true,
  } as const;
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: {
      bootstrap,
      regional,
      publicSettings: { ...publicSettingsDefaults, siteName: "Operations" },
    },
  });
  await router.load();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  onTestFinished(() => client.clear());
  render(
    <QueryClientProvider client={client}>
      <RouterProvider
        router={router}
        InnerWrap={({ children }) => (
          <AdminPreferencesProvider initial={regional}>
            {() => (
              <AdminColorSchemeContext value={createAdminColorScheme("light")}>
                {children}
                <Toaster />
              </AdminColorSchemeContext>
            )}
          </AdminPreferencesProvider>
        )}
      />
    </QueryClientProvider>,
  );
  return router;
}

it.each(restricted)("requires confirmation to sign out on %s", async (path) => {
  server.use(
    api.post("/api/auth/sign-out", ({ response }) => response(200).json({ signedOut: true })),
  );
  const router = await show(path);
  await screen.findByRole("button", { name: en.auth.forcedSignOut });
  await confirmAgentAction(en.auth.forcedSignOut, "End the current session", () =>
    expect(writes()).toEqual([]),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
  expect(writes()).toEqual(["/api/auth/sign-out"]);
});

const operator = {
  userId: "operator",
  sessionId: "original",
  name: "Operator",
  username: "operator",
  email: "operator@example.test",
  deptId: 1,
  impersonatedBy: null,
};
it.each(restricted)("requires confirmation to end Impersonation on %s", async (path) => {
  server.use(
    api.post("/api/sessions/stop-impersonating", ({ response }) => response(200).json(operator)),
  );
  const router = await show(path);
  await screen.findByRole("button", { name: en.shell.stopImpersonation });
  await confirmAgentAction(en.shell.stopImpersonation, "restore your own session", () =>
    expect(writes()).toEqual([]),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(writes()).toEqual(["/api/sessions/stop-impersonating"]);
});

// The dashboard normally opens an SSE connection that lives for the entire Session.
vi.mock("@microsoft/fetch-event-source", () => ({
  EventStreamContentType: "text/event-stream",
  fetchEventSource: async () => {},
}));

async function showDashboard() {
  server.use(
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items: [],
        total: 0,
        unreadCount: 0,
        scopedUnreadCount: 0,
        page: 1,
        pageSize: 1,
        groups: ["ops"],
      }),
    ),
    api.get("/api/notices/inbox", ({ response }) =>
      response(200).json({ items: [], total: 0, unreadCount: 0, page: 1, pageSize: 1 }),
    ),
    api.get("/api/exports", ({ response }) =>
      response(200).json({
        items: [],
        total: 0,
        activeCount: 0,
        syncExportMaxRows: 5000,
        page: 1,
        pageSize: 1,
      }),
    ),
    api.post("/api/auth/sign-out", ({ response }) => response(200).json({ signedOut: true })),
    api.post("/api/sessions/stop-impersonating", ({ response }) => response(200).json(operator)),
  );
  return show("/dashboard");
}

it("requires confirmation to restore the operator Session from the dashboard banner", async () => {
  await showDashboard();
  await screen.findByRole("button", { name: en.shell.stopImpersonation });
  await confirmAgentAction(en.shell.stopImpersonation, "restore your own session", () =>
    expect(writes()).toEqual([]),
  );
  await waitFor(() => expect(writes()).toEqual(["/api/sessions/stop-impersonating"]));
});

it("requires confirmation to sign out through the user menu", async () => {
  const router = await showDashboard();
  fireEvent.click(await screen.findByRole("button", { name: en.shell.userMenu }));
  await screen.findByRole("menuitem", { name: en.shell.signOut });
  const menu = agent.snapshot().find((entry) => entry.component === "menu" && entry.open);
  await confirmAgentAction(
    { ref: menu!.ref, action: "press", args: [en.shell.signOut] },
    en.shell.signOutConsequence,
    () => expect(writes()).toEqual([]),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
  expect(writes()).toEqual(["/api/auth/sign-out"]);
});

it.each(["named", "highlighted"])("guards the %s sign-out command", async (mode) => {
  const router = await showDashboard();
  fireEvent.click(await screen.findByRole("button", { name: en.shell.commandButton }));
  await screen.findByRole("option", { name: en.shell.signOut });
  const command = agent
    .snapshot()
    .find((entry) => entry.component === "command" && !entry.offPage)!;
  if (mode === "highlighted") {
    await performAgentAction({ ref: command.ref, action: "setQuery", args: ["sign o"] });
    await screen.findByRole("option", { name: en.shell.signOut, selected: true });
  }
  await confirmAgentAction(
    { ref: command.ref, action: "run", args: mode === "highlighted" ? [] : [en.shell.signOut] },
    en.shell.signOutConsequence,
    () => expect(writes()).toEqual([]),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
  expect(writes()).toEqual(["/api/auth/sign-out"]);
});
