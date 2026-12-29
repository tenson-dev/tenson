// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentMemoriesPanel } from "@/components/account/agent-memories-panel";
import en from "@/i18n/messages/en-US";
import type { DashboardSession } from "@/lib/auth/auth-bootstrap";
import { AccountView } from "@/routes/_dashboard/account";

import { confirmAgentAction } from "../../support/agent-confirmation";
import { catalogs } from "../../support/locales";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls, requestPaths } = await vi.hoisted(
  () => import("../../support/api-server"),
);
const permissionState = vi.hoisted(() => ({ permitted: true }));

vi.mock("@/lib/auth/authz", () => ({
  useAuthz: () => ({
    isSuperAdmin: false,
    permissions: permissionState.permitted ? [PERMISSIONS.AGENT_CHAT] : [],
  }),
  useHasPermission: (code: string) => permissionState.permitted && code === PERMISSIONS.AGENT_CHAT,
}));

vi.mock("@/components/account/profile", () => ({ ProfilePanel: () => <div>Profile body</div> }));
vi.mock("@/components/account/preferences", () => ({
  PreferencesPanel: () => <div>Preferences body</div>,
}));
vi.mock("@/components/account/api-keys-panel", () => ({
  ApiKeysPanel: () => <div>Tokens body</div>,
}));
vi.mock("@/components/account/login-devices", () => ({
  LoginDevicesPanel: () => <div>Devices body</div>,
}));
vi.mock("@/components/account/change-password", () => ({
  ChangePasswordPanel: () => <div>Password body</div>,
}));
vi.mock("@/components/account/mfa-security-panel", () => ({
  MfaSecurityPanel: () => <div>MFA body</div>,
}));
vi.mock("@/components/account/external-identities", () => ({
  ExternalIdentitiesPanel: () => <div>SSO body</div>,
  useIdentityAccount: () => ({ data: undefined }),
}));

let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
  permissionState.permitted = true;
});
afterEach(() => {
  cleanup();
  unbind();
});

const baseSession: DashboardSession = {
  userId: "u1",
  username: "alice",
  name: "Alice",
  email: "alice@example.com",
  phoneMasked: null,
  hasPhone: false,
  deptId: 1,
  departmentName: "HQ",
  sessionId: "s1",
  roleNames: ["Member"],
  impersonatedBy: null,
  locale: "en-US",
  timezone: "UTC",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function renderWithClient(children: ReactNode, locale: keyof typeof catalogs = "en-US") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children: node }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <IntlProvider locale={locale} messages={catalogs[locale]} timeZone="UTC">
        {node}
      </IntlProvider>
    </QueryClientProvider>
  );
  return render(children, { wrapper: Wrapper });
}

describe("Agent memories in Account Center", () => {
  it("lists memories, retries on error, and deletes only after confirmation", async () => {
    const memory = { id: crypto.randomUUID(), text: "My usual Department is 42" };
    let deleted = "";
    server.use(
      api.untyped.get(
        location.origin + "/api/agents/memories",
        () => new Response(null, { status: 503 }),
        { once: true },
      ),
      api.get("/api/agents/{agentId}/capabilities", ({ response }) =>
        response(200).json({
          chatReady: true,
          allowSessionModelOverride: true,
          defaultChat: null,
          models: [],
          memoryEnabled: true,
          transcriptionEnabled: false,
        }),
      ),
      api.get("/api/agents/memories", ({ response }) =>
        response(200).json(deleted ? [] : [memory]),
      ),
      api.delete("/api/agents/memories", ({ query, response }) => {
        deleted = query.get("id") ?? "";
        return response(200).json({ deleted: true });
      }),
    );

    renderWithClient(<AgentMemoriesPanel />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(en.account.memoriesFailed);
    fireEvent.click(within(alert).getByRole("button", { name: en.shell.retry }));

    expect(await screen.findByText(memory.text)).toBeDefined();
    expect(screen.getByText("1 item")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: en.shell.refresh }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.endsWith("/api/agents/memories")).length,
      ).toBeGreaterThanOrEqual(3),
    );
    fireEvent.click(screen.getByRole("button", { name: `Delete memory: ${memory.text}` }));
    const confirm = await screen.findByRole("alertdialog");
    expect(deleted).toBe("");
    fireEvent.click(within(confirm).getByRole("button", { name: en.system.common.deleteConfirm }));
    expect(await screen.findByText(en.account.noMemories)).toBeDefined();
    expect(deleted).toBe(memory.id);
  });

  it("shows the memories tab only with chat Permission outside Impersonation", async () => {
    server.use(
      api.get("/api/agents/{agentId}/capabilities", ({ response }) =>
        response(200).json({
          chatReady: true,
          allowSessionModelOverride: true,
          defaultChat: null,
          models: [],
          memoryEnabled: true,
          transcriptionEnabled: false,
        }),
      ),
      api.get("/api/agents/memories", ({ response }) => response(200).json([])),
      api.get("/api/me/mcp-authorizations", ({ response }) => response(200).json([])),
    );

    function Harness({ session = baseSession }: { session?: DashboardSession }) {
      const [tab, setTab] = useState<
        "profile" | "security" | "devices" | "tokens" | "preferences" | "memories" | "mcp"
      >("profile");
      return (
        <AccountView
          session={session}
          publicSettings={{ passwordMinLength: 8 }}
          searchTab={tab}
          onSelectTab={setTab}
        />
      );
    }

    const { rerender } = renderWithClient(<Harness />);
    const memoriesTab = await screen.findByRole("tab", { name: en.account.memories });
    fireEvent.click(memoriesTab);
    expect(await screen.findByText(en.account.noMemories)).toBeDefined();

    // Hidden during Impersonation.
    rerender(<Harness session={{ ...baseSession, impersonatedBy: "super-admin" }} />);
    expect(screen.queryByRole("tab", { name: en.account.memories })).toBeNull();
    expect(screen.queryByText(en.account.noMemories)).toBeNull();

    // Hidden when missing chat Permission.
    permissionState.permitted = false;
    rerender(<Harness session={baseSession} />);
    expect(screen.queryByRole("tab", { name: en.account.memories })).toBeNull();

    expect(calls.some((call) => call.url.endsWith("/api/auth-config"))).toBe(false);
  });

  it.each([
    ["zh-CN", "1 条"],
    ["en-US", "1 item"],
    ["ja-JP", "1 件"],
  ] as const)(
    "keeps saved memories visible and deletable when automatic memory is disabled in %s",
    async (locale, count) => {
      const { account, system } = catalogs[locale];
      const memory = { id: crypto.randomUUID(), text: "Previously saved preference" };
      let memories = [memory];
      server.use(
        api.get("/api/agents/{agentId}/capabilities", ({ response }) =>
          response(200).json({
            chatReady: true,
            allowSessionModelOverride: true,
            defaultChat: null,
            models: [],
            memoryEnabled: false,
            transcriptionEnabled: false,
          }),
        ),
        api.get("/api/agents/memories", ({ response }) => response(200).json(memories)),
        api.delete("/api/agents/memories", ({ query, response }) => {
          memories = memories.filter((item) => item.id !== query.get("id"));
          return response(200).json({ deleted: true });
        }),
      );

      renderWithClient(<AgentMemoriesPanel />, locale);
      expect(await screen.findByText(account.memoriesDisabledNotice)).toBeDefined();
      expect(await screen.findByText(memory.text)).toBeDefined();
      expect(screen.getByText(count)).toBeDefined();
      fireEvent.click(
        screen.getByRole("button", { name: account.forget.replace("{text}", memory.text) }),
      );
      await screen.findByRole("alertdialog");
      await confirmAgentAction(system.common.deleteConfirm, account.forgetTitle, () =>
        expect(requestPaths("DELETE")).toEqual([]),
      );
      expect(await screen.findByText(account.noMemories)).toBeDefined();
      expect(requestPaths("DELETE")).toEqual([`/api/agents/memories?id=${memory.id}`]);
      expect(screen.getByText(account.memoriesDisabledNotice)).toBeDefined();
    },
  );
});
