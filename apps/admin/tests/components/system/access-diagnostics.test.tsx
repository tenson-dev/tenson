// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en-US";
import { Route } from "@/routes/_dashboard/system/access-diagnostics";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("uses the linked User and scoped lookups, then explains SELF when a Department is selected", async () => {
  const user = { id: "linked", username: "lee", name: "Lee", banned: false, serviceAccount: false };
  vi.spyOn(Route, "useSearch").mockReturnValue({ userId: user.id });
  vi.spyOn(Route, "useNavigate").mockReturnValue(vi.fn());
  server.use(
    api.get("/api/authz/diagnosis/users", ({ response }) => response(200).json({ items: [user] })),
    api.get("/api/departments", ({ response }) =>
      response(200).json({
        items: [
          {
            id: 8,
            name: "North",
            parentId: null,
            isRoot: false,
            path: "8",
            sortOrder: 0,
            status: "active",
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        ],
      }),
    ),
    api.get("/api/authz/diagnosis", ({ request, response }) => {
      const check = new URL(request.url).searchParams.get("targetDeptId") === "8";
      return response(200).json({
        user,
        isSuperAdmin: false,
        roles: [
          {
            id: 1,
            code: "reader",
            name: "Reader",
            dataScope: "SELF",
            status: "active",
            inactiveReason: null,
          },
        ],
        permissions: [
          {
            code: PERMISSIONS.SYSTEM_USER_LIST,
            sourceRoleIds: [1],
            disabledRoleIds: [],
            effective: true,
            excludedByApiKey: false,
          },
        ],
        dataScopes: [
          {
            roleId: 1,
            roleCode: "reader",
            dataScope: "SELF",
            reason: check ? "creator_required" : null,
            verdict: check ? "conditional" : null,
          },
        ],
        apiKeys: [],
        departmentPreview: [],
        hiddenDepartmentCount: 0,
        visibleDepartmentCount: 0,
        verdict: check ? "conditional" : "allowed",
        reason: check ? "creator_required" : "granted",
      });
    }),
  );
  const unbind = bindTestRegionalPreferences();
  const Page = Route.options.component!;
  const client = new QueryClient();
  try {
    render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en-US" messages={en} timeZone="UTC">
          <Page />
        </IntlProvider>
      </QueryClientProvider>,
    );
    await screen.findByText(PERMISSIONS.SYSTEM_USER_LIST);
    expect(screen.queryByText(en.system.diagnosis.apiKey)).toBeNull();
    const input = screen.getByRole("combobox", { name: en.system.diagnosis.department });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "North" }));
    await screen.findByText(en.system.diagnosis.creator_required, { selector: "output" });
    const urls = calls.map((req) => new URL(req.url));
    expect(
      urls.some(
        (url) =>
          url.searchParams.get("targetUserId") === user.id &&
          url.searchParams.get("targetDeptId") === "8",
      ),
    ).toBe(true);
    expect(urls.map((url) => url.pathname)).not.toContain("/api/users");
  } finally {
    cleanup();
    client.clear();
    unbind();
  }
});
