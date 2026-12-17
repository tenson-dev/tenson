// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { chat, fakeText, toServerSentEventsResponse } from "@workspace/agent/testing";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { afterEach, expect, it, vi } from "vitest";

import { CommandMenu } from "@/components/command-menu";
import messages from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/color-scheme";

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
  expect(await screen.findByText("existing")).toBeDefined();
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
