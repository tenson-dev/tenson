// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { approvalSchema, defineFormInterrupt, toolDefinition } from "@tenson/agent/client";
import { chat, fakeText, toServerSentEventsResponse } from "@tenson/agent/testing";
import { userListNavigation, userStatusForm, userStatusProposal } from "@tenson/shared";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { CommandMenu } from "@/components/command-menu";
import { RealtimeProvider } from "@/components/realtime-provider";
import messages from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/color-scheme";
import * as realtime from "@/lib/realtime";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

beforeEach(() => {
  server.use(agentAttachmentCapabilities(), agentCapabilities());
  return bindTestRegionalPreferences();
});
const { agentAttachmentCapabilities, agentCapabilities, api, server, calls } = await vi.hoisted(
  () => import("../support/api-server"),
);
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  useRouter: () => ({ navigate }),
}));
vi.mock("@/lib/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: true, permissions: [] }),
  useHasPermission: () => true,
}));
vi.mock("@/i18n/preferences-provider", () => ({
  useAdminPreferences: () => ({ locale: "en-US", pending: false }),
}));
const labels = messages.shell.copilot;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
// Keep the lazy module's cold transform outside the interaction timeout.
beforeAll(async () => {
  await import("@/components/agent/copilot");
}, 30_000);
afterEach(() => {
  cleanup();
  client.clear();
  navigate.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
function mockCapability(enabled: boolean) {
  server.use(
    api.get("/api/auth-config", ({ response }) =>
      response(200).json({
        captcha: { provider: "none", siteKey: null },
        ...(enabled ? { aiEnabled: true as const } : {}),
      }),
    ),
  );
}

function show(enabled: boolean) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockCapability(enabled);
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

it("does not offer or fetch chat while the capability is pending or absent", async () => {
  show(false);
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("listbox").textContent).not.toContain(labels.open);
  await client.refetchQueries();
  expect(calls.some((r) => r.url.endsWith("/api/auth-config"))).toBe(true);
  expect(screen.getByRole("listbox").textContent).not.toContain(labels.open);
  expect(calls.some((r) => r.url.includes("/agents/"))).toBe(false);
});

it("removes the command without fetching chat when the capability is no longer advertised", async () => {
  show(true);
  fireEvent.click(screen.getByRole("button"));
  await screen.findByText(labels.open);
  mockCapability(false);
  await client.invalidateQueries();
  await waitFor(() => expect(screen.getByRole("listbox").textContent).not.toContain(labels.open));
  expect(calls.some((r) => r.url.includes("/agents/"))).toBe(false);
});

it("retries a failed thread list without reopening the copilot", async () => {
  openNewChat();
  server.use(
    api.untyped.get(
      location.origin + "/api/agents/copilot/threads",
      () => new Response(null, { status: 503 }),
      { once: true },
    ),
  );
  fireEvent.click(await screen.findByText(labels.open));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(labels.failed);
  fireEvent.click(within(alert).getByRole("button", { name: messages.shell.retry }));
  expect(await screen.findByRole("textbox", { name: labels.message })).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("opens the command, hydrates the latest thread and renders streamed text as text", async () => {
  const adapter = fakeText();
  adapter.setResponses([{ text: "<b>Hello</b>" }]);
  const path = location.origin + "/api/agents/copilot/chat";
  let body: unknown;
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) =>
      response(200).json([
        {
          id: "existing",
          title: "",
          updatedAt: new Date().toISOString(),
          pinnedAt: null,
          archivedAt: null,
        },
      ]),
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

it.each(["up", "down"] as const)(
  "rates an assistant reply (%s) on the current thread",
  async (rating) => {
    const received: unknown[] = [];
    server.use(
      api.get("/api/agents/{agentId}/threads", ({ response }) =>
        response(200).json([
          {
            id: "mine",
            title: "",
            updatedAt: new Date().toISOString(),
            pinnedAt: null,
            archivedAt: null,
          },
        ]),
      ),
      api.untyped.get(location.origin + "/api/agents/copilot/chat", () =>
        Response.json({
          messages: [
            { role: "user", id: "ask", parts: [{ type: "text", content: "When?" }] },
            { role: "assistant", id: "reply", parts: [{ type: "text", content: "Tomorrow" }] },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
      api.post("/api/agents/{agentId}/feedback", async ({ request, response }) => {
        received.push(await request.json());
        return response(202).json({ accepted: true });
      }),
    );
    show(true);
    fireEvent.click(screen.getByRole("button"));
    fireEvent.click(await screen.findByText(labels.open));
    fireEvent.click(await screen.findByRole("button", { name: labels.feedback.down }));
    fireEvent.click(screen.getByRole("checkbox", { name: labels.feedback.incorrect }));
    fireEvent.change(screen.getByRole("textbox", { name: labels.feedback.comment }), {
      target: { value: "About the date" },
    });
    if (rating === "up") {
      fireEvent.click(screen.getByRole("button", { name: labels.feedback.up }));
      expect(screen.queryByRole("checkbox", { name: labels.feedback.incorrect })).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: labels.feedback.submit }));
    expect(await screen.findByText(labels.feedback.sent)).toBeDefined();
    expect(received).toEqual([
      {
        threadId: "mine",
        messageId: "reply",
        rating,
        comment: "About the date",
        ...(rating === "down" && { tags: ["incorrect"] }),
      },
    ]);
  },
);

it("submits the scope and reviewed edits through native interrupts with independent request keys", async () => {
  const adapter = fakeText();
  const proposal = { id: "user1", username: "zhang", banned: true, banReason: "Review" };
  adapter.setResponses([
    { toolCalls: [{ name: "updateUserStatus", input: proposal }] },
    { text: "Done" },
  ]);
  const form = defineFormInterrupt(userStatusForm);
  const path = location.origin + "/api/agents/copilot/chat";
  const keys = new Set<string>();
  const answers: unknown[] = [];
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json([])),
    api.untyped.get(path, () => Response.json({ messages: [], interrupts: null, activeRun: null })),
    api.untyped.post(path, async ({ request }) => {
      const { threadId, runId, resume } = (await request.json()) as {
        threadId: string;
        runId: string;
        resume?: unknown[];
      };
      const input = {
        adapter,
        threadId,
        runId,
        messages: [{ role: "user" as const, content: "Handle Zhang" }],
      };
      if (!resume?.length)
        return toServerSentEventsResponse(
          chat({
            ...input,
            interrupts: [form],
            middleware: [
              {
                onInterruptBoundary() {
                  return {
                    interrupts: [
                      form.interrupt({
                        key: "scope",
                        message: "Choose",
                        reason: "scope",
                        payload: {
                          users: [{ id: "user1", username: "zhang", name: "Zhang", banned: false }],
                        },
                      }),
                    ],
                  };
                },
              },
            ],
          }),
        );
      answers.push(...resume);
      const key = request.headers.get("Idempotency-Key");
      if (key) keys.add(key);
      const tool = toolDefinition({
        ...userStatusProposal,
        needsApproval: true,
        approvalSchema,
      }).server(() => ({}));
      return toServerSentEventsResponse(chat({ ...input, tools: [tool] }));
    }),
  );
  show(true);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));
  fireEvent.change(await screen.findByRole("textbox", { name: labels.message }), {
    target: { value: "Handle Zhang" },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  await screen.findByText(labels.scope);
  expect(screen.getByRole("button", { name: labels.next }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("combobox", { name: labels.status }));
  fireEvent.click(await screen.findByRole("option", { name: labels.disable }));
  fireEvent.click(screen.getByRole("button", { name: labels.next }));
  const reason = await screen.findByRole("textbox", { name: labels.reason });
  fireEvent.change(reason, { target: { value: "Confirmed" } });
  expect(screen.getByText("Review").tagName).toBe("DEL");
  expect(screen.getByText("Confirmed").tagName).toBe("INS");
  fireEvent.click(screen.getByRole("button", { name: labels.approve }));
  await screen.findByText("Done");
  expect(keys.size).toBe(2);
  expect(answers).toMatchObject([
    { status: "resolved", payload: { id: "user1", banned: true } },
    {
      status: "resolved",
      payload: { approved: true, payload: {}, editedArgs: { ...proposal, banReason: "Confirmed" } },
    },
  ]);
});

function openNewChat() {
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json([])),
    api.untyped.get(location.origin + "/api/agents/copilot/chat", () =>
      Response.json({ messages: [], activeRun: null, interrupts: null }),
    ),
  );
  show(true);
  fireEvent.click(screen.getByRole("button"));
}

it("keeps memory management out of the Copilot drawer and does not fetch memories", async () => {
  openNewChat();
  fireEvent.click(await screen.findByText(labels.open));
  const dialog = await screen.findByRole("dialog", { name: labels.title });
  expect(within(dialog).queryByRole("link", { name: /memor/i })).toBeNull();
  expect(within(dialog).queryByRole("button", { name: /memor/i })).toBeNull();
  expect(calls.some((call) => call.url.endsWith("/memories"))).toBe(false);
});

it("previews the Department filter and navigates to disabled Users on client dispatch", async () => {
  const adapter = fakeText();
  const filters = { deptId: 42, status: "disabled" };
  adapter.setResponses([{ toolCalls: [{ name: "openUsers", input: filters }] }, { text: "Done" }]);
  let receipt: unknown;
  server.use(
    api.untyped.post(location.origin + "/api/agents/copilot/chat", async ({ request }) => {
      const body = (await request.json()) as { threadId: string; runId: string; resume?: unknown };
      receipt = body.resume;
      return toServerSentEventsResponse(
        chat({
          adapter,
          runId: body.runId,
          threadId: body.threadId,
          messages: [{ role: "user", content: "Visit" }],
          tools: [toolDefinition(userListNavigation).client()],
        }),
      );
    }),
  );
  openNewChat();
  fireEvent.click(await screen.findByText(labels.open));
  fireEvent.change(
    await screen.findByRole("textbox", { name: labels.message }, { timeout: 5000 }),
    { target: { value: "Visit" } },
  );
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  expect(await screen.findByText("Department 42")).toBeDefined();
  expect(screen.getByText("Disabled")).toBeDefined();
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith({ to: "/system/users", search: filters }),
  );
  expect(await screen.findByText("Done")).toBeDefined();
  expect(receipt).toMatchObject([{ status: "resolved", payload: { opened: true } }]);
  expect(navigate).toHaveBeenCalledOnce();
});

it("renders progressive structured filters without exposing JSON or navigating", async () => {
  const adapter = fakeText();
  adapter.setResponses([{ text: JSON.stringify({ deptId: 31, status: "disabled" }) }]);
  const release = Promise.withResolvers<void>();
  server.use(
    api.untyped.post(location.origin + "/api/agents/copilot/chat", async ({ request }) => {
      const { threadId, runId } = (await request.json()) as { threadId: string; runId: string };
      const stream = chat({
        adapter,
        threadId,
        runId,
        messages: [{ role: "user", content: "Preview" }],
        outputSchema: userListNavigation.inputSchema,
        stream: true,
      });
      async function* split() {
        for await (const chunk of stream) {
          if (chunk.type !== "TEXT_MESSAGE_CONTENT") {
            yield chunk;
            continue;
          }
          const offset = chunk.delta.indexOf(",");
          yield { ...chunk, delta: chunk.delta.slice(0, offset) };
          await release.promise;
          yield { ...chunk, delta: chunk.delta.slice(offset) };
        }
      }
      return toServerSentEventsResponse(split());
    }),
  );
  openNewChat();
  fireEvent.click(await screen.findByText(labels.open));
  fireEvent.change(await screen.findByRole("textbox", { name: labels.message }), {
    target: { value: "Preview" },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  try {
    expect(await screen.findByText("Department 31")).toBeDefined();
    expect(screen.queryByText("Disabled")).toBeNull();
  } finally {
    release.resolve();
  }
  expect(await screen.findByText("Disabled")).toBeDefined();
  expect(screen.getByRole("log").textContent).not.toContain("deptId");
  expect(navigate).not.toHaveBeenCalled();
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
      response(200).json([
        {
          id: "existing",
          title: "",
          updatedAt: new Date().toISOString(),
          pinnedAt: null,
          archivedAt: null,
        },
      ]),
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

it("switches between recent threads and starts a blank conversation without hardcoded suggestions", async () => {
  const adapter = fakeText();
  const prompt = "Count my conversations";
  adapter.setResponses([{ text: "Starter reply" }]);
  const path = location.origin + "/api/agents/copilot/chat";
  const loadedThreads: string[] = [];
  let sentBody: unknown;
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) =>
      response(200).json([
        {
          id: "t1",
          title: "Latest thread",
          updatedAt: new Date().toISOString(),
          pinnedAt: null,
          archivedAt: null,
        },
        {
          id: "t2",
          title: "Older thread",
          updatedAt: new Date(Date.now() - 10_000).toISOString(),
          pinnedAt: null,
          archivedAt: null,
        },
      ]),
    ),
    api.untyped.get(path, ({ request }) => {
      const id = new URL(request.url).searchParams.get("threadId") ?? "";
      loadedThreads.push(id);
      if (id === "t2") {
        return Response.json({
          messages: [
            {
              role: "assistant",
              id: "old-reply",
              parts: [
                { type: "thinking", content: "Looked up history" },
                { type: "text", content: "From older thread" },
              ],
            },
          ],
          activeRun: null,
          interrupts: null,
        });
      }
      return Response.json({ messages: [], activeRun: null, interrupts: null });
    }),
    api.untyped.post(path, async ({ request }) => {
      sentBody = await request.json();
      return toServerSentEventsResponse(
        chat({
          adapter,
          threadId: "t1",
          messages: [{ role: "user", content: prompt }],
        }),
      );
    }),
  );

  show(true);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));

  // Switch to an older thread from the AI Elements header selector.
  fireEvent.click(await screen.findByRole("combobox", { name: labels.threads }));
  fireEvent.click(await screen.findByRole("option", { name: "Older thread" }));
  expect(await screen.findByText("From older thread")).toBeDefined();
  expect(loadedThreads).toContain("t2");

  // Expand reasoning part rendered with TraceCollapsible.
  fireEvent.click(screen.getByRole("button", { name: labels.thought }));
  expect(screen.getByText("Looked up history")).toBeDefined();

  // Start a new thread, verify empty state renders title/description + dynamic permission-aware suggestions.
  fireEvent.click(screen.getByRole("button", { name: labels.newChat }));
  expect(await screen.findByText(labels.emptyTitle)).toBeDefined();
  expect(screen.getByText(labels.emptyDescription)).toBeDefined();
  const empty = screen.getByText(labels.emptyTitle).closest("[data-slot='empty']");
  expect(empty).not.toBeNull();
  const suggestionButtons = within(empty as HTMLElement).queryAllByRole("button");
  expect(suggestionButtons.length).toBeGreaterThanOrEqual(2);
  expect(suggestionButtons.length).toBeLessThanOrEqual(4);
  fireEvent.change(screen.getByRole("textbox", { name: labels.message }), {
    target: { value: prompt },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  expect(await screen.findByText("Starter reply")).toBeDefined();
  expect(sentBody).toMatchObject({
    messages: expect.arrayContaining([expect.objectContaining({ role: "user", content: prompt })]),
  });
});

it("omits empty or internal tool-only assistant turns and renders Markdown bold text", async () => {
  const path = location.origin + "/api/agents/copilot/chat";
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ response }) =>
      response(200).json([
        {
          id: "t-tools",
          title: "Audit run",
          updatedAt: new Date().toISOString(),
          pinnedAt: null,
          archivedAt: null,
        },
      ]),
    ),
    api.untyped.get(path, () =>
      Response.json({
        messages: [
          { role: "user", id: "u1", parts: [{ type: "text", content: "Check bans" }] },
          {
            role: "assistant",
            id: "a-skill",
            parts: [
              {
                type: "tool-call",
                id: "tc1",
                name: "loadSkill",
                arguments: '{"name":"dept-audit-export"}',
                state: "input-complete",
              },
              { type: "tool-result", toolCallId: "tc1", content: "{}", state: "complete" },
            ],
          },
          {
            role: "assistant",
            id: "a-empty",
            parts: [],
          },
          {
            role: "assistant",
            id: "a-final",
            parts: [{ type: "text", content: "Total banned: **0 users**." }],
          },
        ],
        activeRun: null,
        interrupts: null,
      }),
    ),
  );

  show(true);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));

  const log = await screen.findByRole("log");
  expect(await within(log).findByText("0 users")).toBeDefined();
  expect(within(log).getByText("0 users").tagName).toBe("STRONG");
  // Only the final visible assistant turn should render the assistant header.
  expect(within(log).getAllByText(labels.title)).toHaveLength(1);
});

it("hides archived threads and preserves pinned-first order in the Copilot drawer selector", async () => {
  const path = location.origin + "/api/agents/copilot/chat";
  let requestedArchived: string | null = null;
  server.use(
    api.get("/api/agents/{agentId}/threads", ({ request, response }) => {
      requestedArchived = new URL(request.url).searchParams.get("archived");
      return response(200).json([
        {
          id: "t-pinned",
          title: "Pinned review",
          updatedAt: "2026-12-17T00:00:00.000Z",
          pinnedAt: "2026-12-18T00:00:00.000Z",
          archivedAt: null,
        },
        {
          id: "t-archived",
          title: "Old archived thread",
          updatedAt: "2026-12-19T00:00:00.000Z",
          pinnedAt: null,
          archivedAt: "2026-12-19T01:00:00.000Z",
        },
        {
          id: "t-normal",
          title: "Recent thread",
          updatedAt: "2026-12-18T00:00:00.000Z",
          pinnedAt: null,
          archivedAt: null,
        },
      ]);
    }),
    api.untyped.get(path, () => Response.json({ messages: [], activeRun: null, interrupts: null })),
  );

  show(true);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));

  const selector = await screen.findByRole("combobox", { name: labels.threads });
  expect(requestedArchived).toBe("active");
  fireEvent.click(selector);
  const options = await screen.findAllByRole("option");
  expect(options.map((opt) => opt.textContent?.trim())).toEqual([
    expect.stringContaining("Pinned review"),
    expect.stringContaining("Recent thread"),
  ]);
});
