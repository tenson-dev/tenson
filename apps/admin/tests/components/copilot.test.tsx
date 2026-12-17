// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { toolDefinition } from "@workspace/agent/client";
import { chat, fakeText, toServerSentEventsResponse } from "@workspace/agent/testing";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { CommandMenu } from "@/components/command-menu";
import { RealtimeProvider } from "@/components/realtime-provider";
import messages from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/color-scheme";
import * as realtime from "@/lib/realtime";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

beforeEach(() => bindTestRegionalPreferences());
const { api, server, calls } = await vi.hoisted(() => import("../support/api-server"));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate: vi.fn() }) }));
vi.mock("@/lib/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: true, permissions: [] }),
  useHasPermission: () => true,
}));
vi.mock("@/i18n/preferences-provider", () => ({
  useAdminPreferences: () => ({ locale: "en-US", pending: false }),
}));
const labels = messages.shell.copilot;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
function show(enabled: boolean) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.use(
    api.get("/api/auth-config", ({ response }) =>
      response(200).json({
        captcha: { provider: "none", siteKey: null },
        ...(enabled ? { aiEnabled: true as const } : {}),
      }),
    ),
  );
  render(menu());
}

function menu() {
  return (
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
        <AdminColorSchemeContext value={createAdminColorScheme("light")}>
          <CommandMenu
            copilotSessionId="session"
            menuTree={[]}
            onSignOut={vi.fn()}
            signingOut={false}
          />
        </AdminColorSchemeContext>
      </IntlProvider>
    </QueryClientProvider>
  );
}

it("does not offer or fetch chat when the capability is absent", async () => {
  show(false);
  fireEvent.click(screen.getByRole("button"));
  await waitFor(() =>
    expect(
      client
        .getQueryCache()
        .getAll()
        .some((q) => q.state.status === "success"),
    ).toBe(true),
  );
  expect(screen.getByRole("listbox").textContent).not.toContain(labels.open);
  expect(calls.some((r) => r.url.includes("/agents/"))).toBe(false);
});

it("opens the command, hydrates the latest thread and renders streamed text as text", async () => {
  const adapter = fakeText();
  adapter.setResponses([{ text: "<b>Hello</b>" }]);
  const path = location.origin + "/api/agents/copilot/chat";
  let body: unknown;
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) =>
      response(200).json([{ id: "existing", title: "", updatedAt: new Date().toISOString() }]),
    ),
    api.untyped.get(path, ({ request }) =>
      Response.json({
        messages: [
          {
            role: "assistant",
            id: "previous",
            parts: [{ type: "text", content: new URL(request.url).searchParams.get("threadId") }],
          },
        ],
        pendingInterrupts: [],
      }),
    ),
    api.untyped.post(path, async ({ request }) => {
      body = await request.json();
      return toServerSentEventsResponse(
        chat({ adapter, threadId: "existing", messages: [{ role: "user", content: "Hi" }] }),
      );
    }),
  );
  show(true);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));
  expect(await screen.findByText("existing", {}, { timeout: 5000 })).toBeDefined();
  fireEvent.change(screen.getByRole("textbox", { name: labels.message }), {
    target: { value: "Hi" },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  expect(await screen.findByText("<b>Hello</b>")).toBeDefined();
  expect(body).toMatchObject({
    threadId: "existing",
    messages: expect.arrayContaining([expect.objectContaining({ role: "user", content: "Hi" })]),
  });
});

it("updates the streamed Export Job card through the dashboard subscription and requests a fresh download link", async () => {
  const adapter = fakeText();
  const name = "exportBannedUsers";
  const card = { jobId: 42, fileName: "Department.xlsx", totalRows: 2 };
  const tool = toolDefinition({ name, description: "Export" }).server((_, ctx) => {
    ctx?.setResultMetadata?.(card);
    return { accepted: true };
  });
  adapter.setResponses([{ toolCalls: [{ name, input: {} }] }, { text: "Ready to prepare" }]);
  const path = location.origin + "/api/agents/copilot/chat";
  const subscription = vi
    .spyOn(realtime, "createRealtimeSubscription")
    .mockReturnValue({ close: vi.fn() });
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  let ready = false;
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json([])),
    api.untyped.get(path, () => Response.json({ messages: [], pendingInterrupts: [] })),
    api.untyped.post(path, () =>
      toServerSentEventsResponse(
        chat({
          adapter,
          threadId: "audit",
          messages: [{ role: "user", content: "Export" }],
          tools: [tool],
        }),
      ),
    ),
    api.get("/api/exports", ({ response, request }) => {
      expect(new URL(request.url).searchParams.get("jobId")).toBe("42");
      return response(200).json({
        page: 1,
        pageSize: 1,
        total: 1,
        activeCount: ready ? 0 : 1,
        syncExportMaxRows: 5000,
        items: [
          {
            id: 42,
            fileName: card.fileName,
            bizType: "users",
            totalRows: 2,
            fileId: ready ? 17 : null,
            status: ready ? "completed" : "processing",
            expiresAt: null,
            finishedAt: null,
            createdAt: "2026-01-01T00:00:00Z",
            errorCode: null,
            errorMessage: null,
          },
        ],
      });
    }),
    api.get("/api/exports/{id}/download-url", ({ response }) =>
      response(200).json({
        jobId: 42,
        fileId: 17,
        fileName: card.fileName,
        downloadUrl: "https://example.com/report.xlsx",
        expiresAt: "2099-01-01T00:00:00Z",
        expiresInSeconds: 30,
      }),
    ),
  );
  show(true);
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
        <RealtimeProvider sessionId="session" />
      </IntlProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));
  fireEvent.change(await screen.findByRole("textbox", { name: labels.message }), {
    target: { value: "Export" },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  expect(await screen.findByText(card.fileName)).toBeDefined();
  expect(await screen.findByText(messages.exports.processing)).toBeDefined();
  const label = messages.transfer.controlledDownload;
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  ready = true;
  subscription.mock.calls[0]![0].handlers.onExportCompleted!({
    jobId: "42",
    fileName: card.fileName,
    completedAt: "2026-01-01T00:00:00Z",
    downloadUrl: "/api/exports/42/download",
  });
  fireEvent.click(await screen.findByRole("button", { name: label }));
  await waitFor(() => expect(clicked).toHaveBeenCalledOnce());
  expect(calls.some((request) => request.url.endsWith("/api/exports/42/download-url"))).toBe(true);
});

it("restores Copilot after hydration and joins an active run without resending the turn", async () => {
  const adapter = fakeText();
  adapter.setResponses([{ text: "Rejoined" }]);
  const path = location.origin + "/api/agents/copilot/chat";
  const runId = "streaming";
  let active = false;
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) =>
      response(200).json([{ id: "existing", title: "", updatedAt: new Date().toISOString() }]),
    ),
    api.untyped.get(path, ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.get("runId") === runId && params.get("offset") === "-1")
        return toServerSentEventsResponse(
          chat({
            adapter,
            threadId: "existing",
            runId,
            messages: [{ role: "user", content: "Hi" }],
          }),
        );
      return Response.json({
        messages: [],
        activeRun: active ? { runId } : null,
        interrupts: null,
      });
    }),
  );
  show(true);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));
  await screen.findByRole("textbox", { name: labels.message });
  cleanup();
  active = true;
  // Keep the capability cached so it is already enabled on the first client render.
  const container = document.body.appendChild(document.createElement("div"));
  const storage = sessionStorage;
  vi.stubGlobal("sessionStorage", undefined);
  container.innerHTML = renderToString(menu());
  vi.stubGlobal("sessionStorage", storage);
  const onRecoverableError = vi.fn();
  render(menu(), { container, hydrate: true, onRecoverableError });
  expect(await screen.findByText("Rejoined")).toBeDefined();
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(calls.some((request) => request.method === "POST")).toBe(false);
});
