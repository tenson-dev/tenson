// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { allowSessionModelOverrideSetting } from "@tenson/shared/settings";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SettingsPage } from "@/components/system/settings-page";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/authz";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
const { key } = allowSessionModelOverrideSetting;
const label = en.settings.fields.allowSessionModelOverride.label;
const capabilityKey = [
  "get",
  "/api/agents/{agentId}/capabilities",
  { params: { path: { agentId: "copilot" } } },
];

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
});
afterEach(() => {
  cleanup();
  unbind();
  vi.unstubAllGlobals();
});

function renderSettings(permissions: AuthzMe["permissions"], impersonated = false) {
  const authz: AuthzMe = {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["agent_reader"],
    permissions,
    dataScopes: [],
  };
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory({ initialEntries: ["/agent/settings"] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(capabilityKey, { allowSessionModelOverride: true });
  render(
    <QueryClientProvider client={client}>
      <RouterContextProvider router={router}>
        <IntlProvider locale="en-US" messages={en} timeZone="UTC">
          <AuthzProvider initialAuthz={authz}>
            <SettingsPage
              scope="agent"
              activeGroup="agent"
              onGroupChange={vi.fn()}
              impersonated={impersonated}
            />
          </AuthzProvider>
        </IntlProvider>
      </RouterContextProvider>
    </QueryClientProvider>,
  );
  return client;
}

function group(configured: boolean): ApiComponents["schemas"]["SystemSettingGroup"] {
  return {
    id: "agent",
    items: [
      {
        key,
        configured,
        defaultValue: true,
        value: !configured,
        sensitive: false,
        source: configured ? "config" : "default",
        updatedByName: configured ? "Alice" : null,
        updatedAt: null,
        updatedByArchived: false,
      },
    ],
  };
}

describe("Agent Settings (/agent/settings)", () => {
  it("loads without a single tab, saves a changed policy and confirms reset, refreshing Copilot each time", async () => {
    let current = group(false);
    const patches: unknown[] = [];
    server.use(
      api.get("/api/agents/settings", ({ response }) => response(200).json({ groups: [current] })),
      api.patch("/api/agents/settings/{group}", async ({ request, response }) => {
        patches.push(await request.json());
        current = group(true);
        return response(200).json(current);
      }),
      api.post("/api/agents/settings/{group}/reset", ({ response }) => {
        current = group(false);
        return response(200).json(current);
      }),
    );
    const client = renderSettings([
      PERMISSIONS.AGENT_SETTING_READ,
      PERMISSIONS.AGENT_SETTING_UPDATE,
    ]);
    const toggle = await screen.findByRole("switch", { name: label });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const save = screen.getByRole<HTMLButtonElement>("button", { name: en.system.common.save });
    expect(save.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await screen.findByText(/Alice/);
    expect(patches).toEqual([{ [key]: false }]);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(client.getQueryState(capabilityKey)?.isInvalidated).toBe(true);
    client.setQueryData(capabilityKey, { allowSessionModelOverride: false });
    fireEvent.click(screen.getByRole("button", { name: en.system.settings.resetGroup }));
    const dialog = await screen.findByRole("alertdialog");
    expect(calls.some(({ method }) => method === "POST")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: en.system.settings.resetConfirm }));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByText(/Alice/)).toBeNull();
    expect(client.getQueryState(capabilityKey)?.isInvalidated).toBe(true);
    expect(
      calls.filter(({ method }) => method !== "GET").map(({ url }) => new URL(url).pathname),
    ).toEqual(["/api/agents/settings/agent", "/api/agents/settings/agent/reset"]);
  });

  it("keeps readers read-only even with System Setting update permission", async () => {
    server.use(
      api.get("/api/agents/settings", ({ response }) =>
        response(200).json({ groups: [group(true)] }),
      ),
    );
    renderSettings([PERMISSIONS.AGENT_SETTING_READ, PERMISSIONS.SYSTEM_SETTING_UPDATE]);
    const toggle = await screen.findByRole("switch", { name: label });
    expect(toggle.matches(":disabled, [aria-disabled=true], [data-disabled]")).toBe(true);
    expect(screen.queryByRole("button", { name: en.system.common.save })).toBeNull();
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
  });

  it("blocks Impersonation without fetching settings", () => {
    renderSettings([PERMISSIONS.AGENT_SETTING_READ, PERMISSIONS.AGENT_SETTING_UPDATE], true);
    expect(screen.getByRole("alert").textContent).toContain(
      en.agent.settings.impersonationBlockedTitle,
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
