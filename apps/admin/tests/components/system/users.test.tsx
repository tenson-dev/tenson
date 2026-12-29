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

import type { UserItem } from "@/components/system/user-modals";
import en from "@/i18n/messages/en-US";
import { AdminPreferencesProvider } from "@/i18n/preferences-provider";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";
import { Route } from "@/routes/_dashboard/system/users";

import { agent, confirmAgentAction, performAgentAction } from "../../support/agent-confirmation";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const target: UserItem = {
  id: "alice",
  username: "alice",
  name: "Alice",
  email: "alice@example.test",
  phoneMasked: "138****1234",
  deptId: 1,
  deptName: "HQ",
  banned: false,
  banReason: null,
  isSuperAdmin: false,
  serviceAccount: false,
  roleIds: [],
  roleNames: [],
  createdBy: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

function renderUsers(permissions: AuthzMe["permissions"], items: UserItem[] = []) {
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
    routeTree: root.addChildren([
      dashboard.addChildren([users]),
      createRoute({ getParentRoute: () => root, path: "/", component: () => "Home" }),
    ]),
  });
  vi.spyOn(Route, "useRouteContext").mockImplementation(() => users.useRouteContext());
  vi.spyOn(Route, "useSearch").mockImplementation(() => users.useSearch());
  server.use(
    api.get("/api/departments", ({ response }) => response(200).json({ items: [] })),
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({ code: String(params.code), items: [] }),
    ),
    api.get("/api/users", ({ response }) =>
      response(200).json({ items, total: items.length, page: 1, pageSize: 10 }),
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

const writes = () => calls.filter((r) => r.method === "POST");
const paths = () => calls.map((request) => new URL(request.url).pathname);

it("reveals the selected User's phone when display names and masks match", async () => {
  const users = ["alex", "sam"].map((username) => ({
    ...target,
    id: "id-" + username,
    username,
    email: username + "@example.test",
  }));
  server.use(
    api.get("/api/users/{id}/phone", ({ params, response }) =>
      response(200).json({
        id: String(params.id),
        phone: "13812340000",
        phoneMasked: target.phoneMasked,
      }),
    ),
  );
  renderUsers([PERMISSIONS.SYSTEM_USER_VIEW_PHONE], users);
  await screen.findAllByText(target.phoneMasked!);
  const labels = agent
    .snapshot()
    .filter((item) => !item.offPage && item.label?.startsWith("View phone number"))
    .map((item) => item.label);
  expect(labels).toEqual(["View phone number: alex", "View phone number: sam"]);
  await performAgentAction({ ref: "View phone number: sam", action: "press" });
  await screen.findByText("13812340000");
  expect(paths().filter((path) => path.endsWith("/phone"))).toEqual(["/api/users/id-sam/phone"]);
});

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
it("excludes the audited phone reveal and its actions from the Agent snapshot", async () => {
  const phone = "13812341234";
  server.use(
    api.get("/api/users/{id}/phone", ({ response }) =>
      response(200).json({ id: target.id, phone, phoneMasked: target.phoneMasked }),
    ),
  );
  renderUsers([PERMISSIONS.SYSTEM_USER_VIEW_PHONE], [target]);
  fireEvent.click(await screen.findByText(en.system.common.view));
  await screen.findByText(phone);
  screen.getByRole("button", { name: en.system.common.copy });
  const snapshot = JSON.stringify(agent.snapshot());
  expect(snapshot).not.toContain(phone);
  expect(snapshot).not.toContain(en.system.users.revealPhoneAudit);
  expect(snapshot).not.toContain(en.system.common.copy);
});

it("requires confirmation before an administrator resets a User password and revokes Sessions", async () => {
  server.use(
    api.post("/api/users/{id}/reset-password", ({ response }) =>
      response(200).json({ success: true }),
    ),
  );
  renderUsers([PERMISSIONS.SYSTEM_USER_RESET_PASSWORD], [target]);
  fireEvent.click(await screen.findByText(en.system.users.resetPassword));
  fireEvent.input(await screen.findByLabelText(/^New password/, { selector: "input" }), {
    target: { value: "NewSecret123!" },
  });
  const dialog = agent.snapshot().find((entry) => entry.component === "dialog" && entry.open);
  await confirmAgentAction(
    { ref: dialog!.ref, action: "press", args: [en.system.users.resetConfirm] },
    "Alice and end all their active sessions",
    () => expect(writes()).toHaveLength(0),
  );
  await waitFor(() =>
    expect(writes().map((r) => new URL(r.url).pathname)).toEqual([
      "/api/users/alice/reset-password",
    ]),
  );
  expect(await writes()[0]!.clone().json()).toEqual({
    newPassword: "NewSecret123!",
    mustChangePassword: false,
  });
});

it("requires confirmation before starting Impersonation from the User list", async () => {
  server.use(
    api.post("/api/users/{id}/impersonate", ({ response }) =>
      response(200).json({
        userId: target.id,
        sessionId: "as-alice",
        name: target.name,
        username: target.username,
        email: target.email,
        deptId: target.deptId,
        impersonatedBy: "viewer",
      }),
    ),
  );
  renderUsers([PERMISSIONS.SYSTEM_USER_IMPERSONATE], [target]);
  fireEvent.click(await screen.findByText(en.system.users.impersonate));
  await screen.findByRole("alertdialog");
  await confirmAgentAction(en.system.users.impersonateStart, "Start impersonating Alice", () =>
    expect(writes()).toHaveLength(0),
  );
  await screen.findByText("Home");
  expect(writes().map((r) => new URL(r.url).pathname)).toEqual(["/api/users/alice/impersonate"]);
});
