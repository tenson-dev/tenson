// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { chat, fakeText, toServerSentEventsResponse } from "@tenson/agent/testing";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Copilot from "@/components/agent/chat/copilot";
import {
  AgentPageContextProvider,
  sanitizeAgentPageContext,
  useRegisterAgentPageContext,
} from "@/components/agent/chat/page-context";
import { AgentWorkspace } from "@/components/agent/chat/workspace";
import messages from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/layout/color-scheme";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { agentAttachmentCapabilities, agentCapabilities, api, server } = await vi.hoisted(
  () => import("../../../support/api-server"),
);
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  useRouter: () => ({ navigate }),
}));
vi.mock("@/lib/auth/authz", () => ({
  useAuthz: () => ({ userId: "user-1", isSuperAdmin: true, permissions: [] }),
  useHasPermission: () => true,
}));
vi.mock("@/i18n/preferences-provider", () => ({
  useAdminPreferences: () => ({ locale: "en-US", pending: false }),
}));

const labels = messages.shell.copilot;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => {
  server.use(
    agentAttachmentCapabilities(),
    agentCapabilities(),
    api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json([])),
    api.untyped.get(`${location.origin}/api/agents/copilot/chat`, () =>
      Response.json({ messages: [], runs: [] }),
    ),
  );
  return bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  client.clear();
  navigate.mockClear();
  vi.restoreAllMocks();
});

function MockPage({
  pageKey,
  title,
  filters,
  selectedIds,
}: {
  pageKey: string;
  title: string;
  filters?: Record<string, string | number | boolean | undefined>;
  selectedIds?: string[];
}) {
  useRegisterAgentPageContext({ pageKey, title, filters, selectedIds });
  return <div>{title}</div>;
}

function renderWithProviders(node: React.ReactNode) {
  return render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
        <AdminColorSchemeContext value={createAdminColorScheme("light")}>
          <AgentPageContextProvider>{node}</AgentPageContextProvider>
        </AdminColorSchemeContext>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

describe("Copilot page context chip and forwarding", () => {
  it("shows chip with title/counts, forwards context on send, supports dismiss/restore, and resets on navigation", async () => {
    const forwarded: unknown[] = [];
    const adapter = fakeText();
    server.use(
      api.untyped.post(`${location.origin}/api/agents/copilot/chat`, async ({ request }) => {
        const body = (await request.json()) as {
          threadId: string;
          runId: string;
          forwardedProps?: unknown;
          messages: { role: "user"; content: string }[];
        };
        forwarded.push(body.forwardedProps);
        adapter.setResponses([{ text: "Done." }]);
        return toServerSentEventsResponse(
          chat({
            adapter,
            threadId: body.threadId,
            runId: body.runId,
            messages: body.messages,
          }),
        );
      }),
    );

    const view = renderWithProviders(
      <>
        <MockPage
          pageKey="system.users"
          title="Users"
          filters={{ status: "disabled", password: "should-be-omitted" }}
          selectedIds={["u-1", "u-2"]}
        />
        <Copilot onClose={vi.fn()} />
      </>,
    );

    const chip = await screen.findByLabelText(labels.pageContext.label);
    expect(chip.textContent).toContain("Users");
    expect(chip.textContent).toContain("2 selected");
    expect(chip.textContent).toContain("1 filter");

    const textbox = await screen.findByRole("textbox", { name: labels.message });
    fireEvent.change(textbox, { target: { value: "Analyze selection" } });
    fireEvent.click(screen.getByRole("button", { name: labels.send }));

    await waitFor(() => expect(forwarded).toHaveLength(1));
    expect(forwarded[0]).toEqual({
      pageContext: {
        pageKey: "system.users",
        title: "Users",
        filters: { status: "disabled" },
        selectedIds: ["u-1", "u-2"],
      },
    });

    // Wait for stream to settle before sending next turn
    await waitFor(() => expect(screen.getByRole("button", { name: labels.send })).toBeDefined());

    // Dismiss chip -> next turn omits pageContext
    fireEvent.click(screen.getByRole("button", { name: labels.pageContext.remove }));
    expect(
      screen.getByRole("button", {
        name: "Attach Users context",
      }),
    ).toBeDefined();

    fireEvent.change(textbox, { target: { value: "General question" } });
    fireEvent.click(screen.getByRole("button", { name: labels.send }));

    await waitFor(() => expect(forwarded).toHaveLength(2));
    expect(forwarded[1]).toEqual({});

    await waitFor(() => expect(screen.getByRole("button", { name: labels.send })).toBeDefined());

    // Restore chip -> next turn re-attaches pageContext
    fireEvent.click(screen.getByRole("button", { name: "Attach Users context" }));
    expect((await screen.findByLabelText(labels.pageContext.label)).textContent).toContain("Users");

    // Dismiss again, then navigate to a different page -> auto-resets dismissal
    fireEvent.click(screen.getByRole("button", { name: labels.pageContext.remove }));
    expect(screen.getByRole("button", { name: "Attach Users context" })).toBeDefined();

    view.rerender(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            <AgentPageContextProvider>
              <MockPage pageKey="logs.audit" title="Audit logs" filters={{ statusCode: "500" }} />
              <Copilot onClose={vi.fn()} />
            </AgentPageContextProvider>
          </AdminColorSchemeContext>
        </IntlProvider>
      </QueryClientProvider>,
    );

    const newChip = await screen.findByLabelText(labels.pageContext.label);
    expect(newChip.textContent).toContain("Audit logs");
    expect(newChip.textContent).toContain("1 filter");
  });

  it("does not display or attach business page context inside Agent Workspace", async () => {
    const forwarded: unknown[] = [];
    const adapter = fakeText();
    server.use(
      api.untyped.post(`${location.origin}/api/agents/copilot/chat`, async ({ request }) => {
        const body = (await request.json()) as {
          threadId: string;
          runId: string;
          forwardedProps?: unknown;
          messages: { role: "user"; content: string }[];
        };
        forwarded.push(body.forwardedProps);
        adapter.setResponses([{ text: "Workspace reply." }]);
        return toServerSentEventsResponse(
          chat({
            adapter,
            threadId: body.threadId,
            runId: body.runId,
            messages: body.messages,
          }),
        );
      }),
    );

    renderWithProviders(
      <>
        <MockPage pageKey="system.users" title="Users" selectedIds={["u-1"]} />
        <AgentWorkspace />
      </>,
    );

    const textbox = await screen.findByRole("textbox", { name: labels.message });
    expect(screen.queryByLabelText(labels.pageContext.label)).toBeNull();

    fireEvent.change(textbox, { target: { value: "Hello workspace" } });
    fireEvent.click(screen.getByRole("button", { name: labels.send }));

    await waitFor(() => expect(forwarded).toHaveLength(1));
    expect(forwarded[0]).toEqual({});
  });

  it("drops sensitive filter keys and trims oversized selectedIds without failing validation", () => {
    const sanitized = sanitizeAgentPageContext({
      pageKey: "system.users",
      title: "Users",
      filters: {
        keyword: "alice",
        phone: "13812348888",
        password: "secret",
        empty: "   ",
      },
      selectedIds: ["u-1", "u-1", "u-2"],
    });
    expect(sanitized).toEqual({
      pageKey: "system.users",
      title: "Users",
      filters: { keyword: "alice" },
      selectedIds: ["u-1", "u-2"],
    });
  });

  it("preserves a newly mounted page context when the previous page unmounts", async () => {
    const view = renderWithProviders(
      <>
        <MockPage key="users" pageKey="system.users" title="Users" />
        <Copilot onClose={vi.fn()} />
      </>,
    );
    expect((await screen.findByLabelText(labels.pageContext.label)).textContent).toContain("Users");

    view.rerender(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            <AgentPageContextProvider>
              <MockPage key="roles" pageKey="system.roles" title="Roles" />
              <Copilot onClose={vi.fn()} />
            </AgentPageContextProvider>
          </AdminColorSchemeContext>
        </IntlProvider>
      </QueryClientProvider>,
    );
    expect((await screen.findByLabelText(labels.pageContext.label)).textContent).toContain("Roles");
  });

  it("restores a dismissed page context chip after navigating away and returning to that page", async () => {
    const wrap = (page: ReactNode) => (
      <QueryClientProvider client={client}>
        <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            <AgentPageContextProvider>
              {page}
              <Copilot onClose={vi.fn()} />
            </AgentPageContextProvider>
          </AdminColorSchemeContext>
        </IntlProvider>
      </QueryClientProvider>
    );

    const view = render(wrap(<MockPage key="users-1" pageKey="system.users" title="Users" />));
    const chip = await screen.findByLabelText(labels.pageContext.label);
    expect(chip.textContent).toContain("Users");

    // Dismiss on Users page.
    fireEvent.click(screen.getByRole("button", { name: labels.pageContext.remove }));
    expect(
      screen.getByRole("button", {
        name: labels.pageContext.restore.replace("{title}", "Users"),
      }),
    ).toBeDefined();

    // Navigate to Roles page -> Roles chip is active (not dismissed).
    view.rerender(wrap(<MockPage key="roles" pageKey="system.roles" title="Roles" />));
    expect((await screen.findByLabelText(labels.pageContext.label)).textContent).toContain("Roles");
    expect(screen.getByRole("button", { name: labels.pageContext.remove })).toBeDefined();

    // Navigate back to Users page -> Users chip is restored automatically.
    view.rerender(wrap(<MockPage key="users-2" pageKey="system.users" title="Users" />));
    expect((await screen.findByLabelText(labels.pageContext.label)).textContent).toContain("Users");
    expect(screen.getByRole("button", { name: labels.pageContext.remove })).toBeDefined();
  });
});
