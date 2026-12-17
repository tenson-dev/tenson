// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { approvalSchema, defineFormInterrupt, toolDefinition } from "@workspace/agent/client";
import { chat, fakeText, toServerSentEventsResponse } from "@workspace/agent/testing";
import { userListNavigation, userStatusForm, userStatusProposal } from "@workspace/shared";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { CommandMenu } from "@/components/command-menu";
import messages from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/color-scheme";

const { api, server, calls } = await vi.hoisted(() => import("../support/api-server"));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate }) }));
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
});
afterEach(() => {
  cleanup();
  client.clear();
  navigate.mockClear();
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

it("lists personal memories only on demand and deletes the confirmed entry", async () => {
  const memory = { id: crypto.randomUUID(), text: "My usual Department is 42" };
  let deleted = "";
  server.use(
    api.get("/api/agents/memories", ({ response }) => response(200).json(deleted ? [] : [memory])),
    api.delete("/api/agents/memories", ({ query, response }) => {
      deleted = query.get("id") ?? "";
      return response(200).json({ deleted: true });
    }),
  );
  openNewChat();
  fireEvent.click(await screen.findByText(labels.open));
  const trigger = await screen.findByRole("button", { name: labels.memories }, { timeout: 5000 });
  expect(calls.some((call) => call.url.endsWith("/memories"))).toBe(false);
  fireEvent.click(trigger);
  expect(await screen.findByText(memory.text)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: /Delete memory: My usual Department/ }));
  const confirm = await screen.findByRole("alertdialog");
  expect(deleted).toBe("");
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
  expect(await screen.findByText(labels.noMemories)).toBeDefined();
  expect(deleted).toBe(memory.id);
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
