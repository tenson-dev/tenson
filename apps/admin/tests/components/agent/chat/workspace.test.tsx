// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { chat, fakeText, toServerSentEventsResponse } from "@tenson/agent/testing";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MessageAttachments } from "@/components/agent/attachments/message-attachments";
import { AgentWorkspace } from "@/components/agent/chat/workspace";
import en from "@/i18n/messages/en-US";

import { confirmAgentAction } from "../../../support/agent-confirmation";
import { catalogs } from "../../../support/locales";
import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { agentAttachmentCapabilities, agentCapabilities, api, server, calls } = await vi.hoisted(
  () => import("../../../support/api-server"),
);
const navigate = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  Link: ({ children, to, ...props }: { children?: ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouter: () => ({ navigate }),
}));

vi.mock("@/lib/auth/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: true, permissions: [] }),
  useHasPermission: () => true,
}));

const workspaceLabels = en.agent.workspace;
const copilotLabels = en.shell.copilot;

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
  server.use(agentAttachmentCapabilities(), agentCapabilities());
});

afterEach(() => {
  cleanup();
  unbind();
  navigate.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderWithProviders(
  node: ReactNode,
  client?: QueryClient,
  locale: keyof typeof catalogs = "en-US",
) {
  const queryClient = client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <IntlProvider locale={locale} messages={catalogs[locale]} timeZone="UTC">
          {node}
        </IntlProvider>
      </QueryClientProvider>,
    ),
  };
}

describe("Full-page Agent Workspace (/agent/chat)", () => {
  it("discloses possible original PDF delivery on a follow-up only for visible files", () => {
    const pdf = {
      fileId: 1,
      kind: "pdf",
      filename: "terms.pdf",
      sizeBytes: 50,
      mimeType: "application/pdf",
    };
    renderWithProviders(
      <MessageAttachments
        threadId="t-1"
        messageId="entry"
        attachments={[pdf, { unavailable: true }]}
      />,
    );
    const disclosure = screen.getByTitle(/model may receive the unredacted original/);
    expect(disclosure.title).toContain("terms.pdf");
    expect(screen.queryByText("terms.pdf")).toBeNull();
    expect(within(disclosure).getByRole("button", { name: "Preview terms.pdf" })).toBeDefined();
    expect(screen.getByText(copilotLabels.sentAttachmentUnavailable)).toBeDefined();
  });
  it("hides only revoked attachments and continues renewing visible thumbnails", async () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class extends IntersectionObserver {
        constructor(callback: IntersectionObserverCallback) {
          super(callback);
          callback([{ isIntersecting: true } as IntersectionObserverEntry], this);
        }
      },
    );
    const attachments = [11, 12].map((fileId) => ({
      fileId,
      kind: "image",
      filename: `photo-${fileId}.png`,
      sizeBytes: 50,
      mimeType: "image/png",
    }));
    const renewals: unknown[] = [];
    server.use(
      api.post(
        "/api/agents/{agentId}/threads/{threadId}/attachments/previews",
        async ({ request, response }) => {
          renewals.push(await request.json());
          return response(200).json([
            {
              fileId: 12,
              previewUrl: `https://storage.example/${renewals.length}`,
              expiresAt: new Date(
                Date.now() + (renewals.length === 1 ? 300 : 60_000),
              ).toISOString(),
            },
          ]);
        },
      ),
      api.untyped.get(
        "https://storage.example/:id",
        () =>
          new Response("thumbnail", {
            headers: { "Access-Control-Allow-Origin": location.origin },
          }),
      ),
    );
    renderWithProviders(
      <MessageAttachments threadId="t-1" messageId="entry" attachments={attachments} />,
    );
    await screen.findByText(copilotLabels.sentAttachmentUnavailable);
    expect(screen.queryByRole("button", { name: /photo-11/ })).toBeNull();
    expect(screen.queryByTitle(/photo-11/)).toBeNull();
    expect(screen.getByRole("button", { name: "Preview photo-12.png" })).toBeDefined();
    await waitFor(() =>
      expect(calls.some((r) => r.url === "https://storage.example/2")).toBe(true),
    );
    expect(renewals).toEqual([
      { messageId: "entry", attachmentIds: [11, 12] },
      { messageId: "entry", attachmentIds: [12] },
    ]);
    expect(screen.getByRole("presentation").getAttribute("src")).toMatch(/^blob:/);
  });

  it("renders a tool-only delegation from safe metadata without showing arguments or answers", async () => {
    server.use(
      api.get("/api/agents/{agentId}/threads", ({ response }) =>
        response(200).json([
          {
            id: "delegated",
            title: "Review",
            updatedAt: "2026-12-18T01:00:00.000Z",
            pinnedAt: null,
            archivedAt: null,
          },
        ]),
      ),
      api.untyped.get(location.origin + "/api/agents/copilot/chat", () =>
        Response.json({
          messages: [
            {
              role: "assistant",
              id: "answer",
              parts: [
                {
                  type: "tool-call",
                  name: "delegate_research",
                  id: "d1",
                  state: "complete",
                  arguments: '{"task":"Private task"}',
                  resultMetadata: {
                    delegations: [
                      {
                        slug: "research",
                        name: "Research assistant",
                        parentSlug: "copilot",
                        status: "completed",
                        durationMs: 350,
                        depth: 1,
                      },
                    ],
                  },
                },
                {
                  type: "tool-result",
                  toolCallId: "d1",
                  state: "complete",
                  content: "Private answer",
                },
              ],
            },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
    );
    renderWithProviders(<AgentWorkspace />);
    expect(await screen.findByText("Research assistant")).toBeDefined();
    expect(screen.getByText(en.agent.delegation.completed)).toBeDefined();
    expect(screen.getByText("350 ms")).toBeDefined();
    expect(screen.queryByText(/Private/)).toBeNull();
  });

  function mockAgentThreads() {
    server.use(
      api.get("/api/agents/available", ({ response }) =>
        response(200).json([
          { slug: "copilot", name: "Copilot", description: "" },
          { slug: "reports", name: "Reports", description: "Daily reports" },
        ]),
      ),
      api.get("/api/agents/{agentId}/threads", ({ params, response }) =>
        response(200).json([
          {
            id: params.agentId + "-thread",
            title: params.agentId + " history",
            updatedAt: "2026-12-18T01:00:00.000Z",
            pinnedAt: null,
            archivedAt: null,
          },
        ]),
      ),
      api.untyped.get(location.origin + "/api/agents/:agentId/chat", ({ params, request }) =>
        Response.json({
          messages: [
            {
              role: "assistant",
              id: "answer",
              parts: [
                {
                  type: "text",
                  content:
                    params.agentId + " / " + new URL(request.url).searchParams.get("threadId"),
                },
              ],
            },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
    );
  }

  it("hydrates the linked Agent and Thread without fetching the default chat", async () => {
    mockAgentThreads();
    server.use(
      api.get("/api/agents/{agentId}/threads/{threadId}", ({ params, response }) =>
        response(200).json({
          id: String(params.threadId),
          title: "Linked briefing",
          updatedAt: "2026-12-18T01:00:00.000Z",
          pinnedAt: null,
          archivedAt: null,
        }),
      ),
    );
    renderWithProviders(<AgentWorkspace agentId="reports" threadId="older-briefing" />);
    expect(await screen.findByText("reports / older-briefing")).toBeDefined();
    expect(await screen.findByText("Linked briefing")).toBeDefined();
    expect(calls.some((call) => call.url.includes("/copilot/chat"))).toBe(false);
  });

  it("replaces the default Agent and Thread when switching agents", async () => {
    mockAgentThreads();
    renderWithProviders(<AgentWorkspace />);
    await screen.findByText("copilot / copilot-thread");
    fireEvent.click(screen.getByRole("combobox", { name: "Switch agent" }));
    fireEvent.click(await screen.findByRole("option", { name: "Reports" }));
    await screen.findByText("reports / reports-thread");
    expect(screen.queryByText("copilot / copilot-thread")).toBeNull();
    expect(screen.queryAllByText("copilot history")).toHaveLength(0);
    expect(
      calls.some((call) => new URL(call.url).pathname === "/api/agents/reports/capabilities"),
    ).toBe(true);
  });

  it("lists threads, switches conversations, renders reasoning & Markdown, and keeps memories out", async () => {
    const path = location.origin + "/api/agents/copilot/chat";
    const hydratedIds: string[] = [];
    server.use(
      api.get("/api/agents/{agentId}/threads", ({ response }) =>
        response(200).json([
          {
            id: "t-1",
            title: "Weekly audit",
            updatedAt: "2026-12-18T01:00:00.000Z",
            pinnedAt: null,
            archivedAt: null,
          },
          {
            id: "t-2",
            title: "Department review",
            updatedAt: "2026-12-17T22:00:00.000Z",
            pinnedAt: null,
            archivedAt: null,
          },
        ]),
      ),
      api.untyped.get(path, ({ request }) => {
        const id = new URL(request.url).searchParams.get("threadId") ?? "";
        hydratedIds.push(id);
        if (id === "t-2") {
          return Response.json({
            messages: [
              { role: "user", id: "u2", parts: [{ type: "text", content: "Summarize bans" }] },
              {
                role: "assistant",
                id: "a2",
                parts: [
                  { type: "thinking", content: "Checking department scope" },
                  { type: "text", content: "Found **3 active bans**." },
                ],
              },
            ],
            activeRun: null,
            interrupts: null,
          });
        }
        return Response.json({
          messages: [
            { role: "assistant", id: "a1", parts: [{ type: "text", content: "Audit summary" }] },
          ],
          activeRun: null,
          interrupts: null,
        });
      }),
    );

    renderWithProviders(<AgentWorkspace />);

    expect(await screen.findByText("Audit summary")).toBeDefined();
    expect(hydratedIds).toContain("t-1");

    const nav = screen.getByRole("navigation", { name: workspaceLabels.threadsTitle });
    fireEvent.click(within(nav).getByRole("button", { name: /^Department review/ }));

    expect(await screen.findByText("3 active bans")).toBeDefined();
    expect(screen.getByText("3 active bans").tagName).toBe("STRONG");
    expect(hydratedIds).toContain("t-2");

    fireEvent.click(screen.getByRole("button", { name: copilotLabels.thought }));
    expect(screen.getByText("Checking department scope")).toBeDefined();

    // No memory management controls or /memories fetches in Agent Workspace.
    expect(screen.queryByRole("link", { name: /memor/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /memor/i })).toBeNull();
    expect(calls.some((call) => call.url.endsWith("/memories"))).toBe(false);
  });

  it("creates a blank conversation without preset chips, streams replies, and refreshes the thread list", async () => {
    const adapter = fakeText();
    adapter.setResponses([{ text: "Workspace reply" }]);
    const path = location.origin + "/api/agents/copilot/chat";
    let threads = [
      {
        id: "t-1",
        title: "Existing thread",
        updatedAt: "2026-12-18T01:00:00.000Z",
        pinnedAt: null,
        archivedAt: null,
      },
    ];
    let postedThreadId = "";

    server.use(
      api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json(threads)),
      api.untyped.get(path, () =>
        Response.json({ messages: [], activeRun: null, interrupts: null }),
      ),
      api.untyped.post(path, async ({ request }) => {
        const body = (await request.json()) as { threadId: string };
        postedThreadId = body.threadId;
        threads = [
          {
            id: body.threadId,
            title: "Brand new analysis",
            updatedAt: "2026-12-18T02:00:00.000Z",
            pinnedAt: null,
            archivedAt: null,
          },
          ...threads,
        ];
        return toServerSentEventsResponse(
          chat({
            adapter,
            threadId: body.threadId,
            messages: [{ role: "user", content: "Analyze access" }],
          }),
        );
      }),
    );

    renderWithProviders(<AgentWorkspace />);

    const nav = await screen.findByRole("navigation", { name: workspaceLabels.threadsTitle });
    expect(within(nav).getByText("Existing thread")).toBeDefined();

    const newChatButtons = screen.getAllByRole("button", { name: copilotLabels.newChat });
    fireEvent.click(newChatButtons[0]!);

    expect(await screen.findByText(copilotLabels.emptyTitle)).toBeDefined();
    const empty = screen.getByText(copilotLabels.emptyTitle).closest("[data-slot='empty']");
    expect(empty).not.toBeNull();
    const suggestionButtons = within(empty as HTMLElement).queryAllByRole("button");
    expect(suggestionButtons.length).toBeGreaterThanOrEqual(2);
    expect(suggestionButtons.length).toBeLessThanOrEqual(4);

    fireEvent.change(screen.getByRole("textbox", { name: copilotLabels.message }), {
      target: { value: "Analyze access" },
    });
    fireEvent.click(screen.getByRole("button", { name: copilotLabels.send }));

    expect(await screen.findByText("Workspace reply")).toBeDefined();
    expect(postedThreadId).not.toBe("t-1");
    expect(await within(nav).findByText("Brand new analysis")).toBeDefined();
  });

  it.each(["zh-CN", "en-US", "ja-JP"] as const)(
    "renames a thread via FormDialog and deletes a thread only after confirmation in %s",
    async (locale) => {
      const {
        agent: { workspace },
        system,
        validation,
      } = catalogs[locale];
      const path = location.origin + "/api/agents/copilot/chat";
      let threads = [
        {
          id: "t-1",
          title: "Old title",
          updatedAt: "2026-12-18T01:00:00.000Z",
          pinnedAt: null,
          archivedAt: null,
        },
        {
          id: "t-2",
          title: "Backup thread",
          updatedAt: "2026-12-17T22:00:00.000Z",
          pinnedAt: null,
          archivedAt: null,
        },
      ];
      let patchBody: unknown = null;
      let deletedId = "";

      server.use(
        api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json(threads)),
        api.patch(
          "/api/agents/{agentId}/threads/{threadId}",
          async ({ params, request, response }) => {
            patchBody = await request.json();
            const nextTitle = (patchBody as { title: string }).title;
            threads = threads.map((item) =>
              item.id === params.threadId ? { ...item, title: nextTitle } : item,
            );
            const updated = threads.find((item) => item.id === params.threadId)!;
            return response(200).json(updated);
          },
        ),
        api.delete("/api/agents/{agentId}/threads/{threadId}", ({ params, response }) => {
          deletedId = params.threadId;
          threads = threads.filter((item) => item.id !== params.threadId);
          return response(200).json({ deleted: true });
        }),
        api.untyped.get(path, ({ request }) => {
          const id = new URL(request.url).searchParams.get("threadId");
          return Response.json({
            messages: [
              {
                role: "assistant",
                id: `m-${id}`,
                parts: [{ type: "text", content: `Body ${id}` }],
              },
            ],
            activeRun: null,
            interrupts: null,
          });
        }),
      );

      renderWithProviders(<AgentWorkspace />, undefined, locale);

      expect(await screen.findByText("Body t-1")).toBeDefined();

      // Rename t-1
      fireEvent.click(
        screen.getByRole("button", {
          name: workspace.threadActions.replace("{title}", "Old title"),
        }),
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: workspace.rename }));

      const dialog = await screen.findByRole("dialog", { name: workspace.renameTitle });
      const titleInput = within(dialog).getByRole("textbox", { name: workspace.titleLabel });

      // Reject empty title client-side
      fireEvent.input(titleInput, { target: { value: "   " } });
      fireEvent.click(within(dialog).getByRole("button", { name: system.common.save }));
      expect(await within(dialog).findByText(validation.agentThreadTitleRequired)).toBeDefined();
      expect(patchBody).toBeNull();

      // Submit valid renamed title
      fireEvent.input(titleInput, { target: { value: "Renamed audit" } });
      fireEvent.click(within(dialog).getByRole("button", { name: system.common.save }));

      const nav = screen.getByRole("navigation", { name: workspace.threadsTitle });
      expect(await within(nav).findByText("Renamed audit")).toBeDefined();
      expect(patchBody).toEqual({ title: "Renamed audit" });

      // Delete t-1 with confirmation
      fireEvent.click(
        screen.getByRole("button", {
          name: workspace.threadActions.replace("{title}", "Renamed audit"),
        }),
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: system.common.delete }));

      await screen.findByRole("alertdialog");
      await confirmAgentAction(system.common.deleteConfirm, "Renamed audit", () =>
        expect(deletedId).toBe(""),
      );

      await waitFor(() => expect(deletedId).toBe("t-1"));
      await waitFor(() => expect(within(nav).queryByText("Renamed audit")).toBeNull());
      // Active thread falls back cleanly to remaining thread t-2.
      expect(await screen.findByText("Body t-2")).toBeDefined();
    },
  );

  it("retries failed thread list fetches cleanly", async () => {
    const path = location.origin + "/api/agents/copilot/chat";
    server.use(
      api.untyped.get(
        location.origin + "/api/agents/copilot/threads",
        () => new Response(null, { status: 503 }),
        { once: true },
      ),
      api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json([])),
      api.untyped.get(path, () =>
        Response.json({ messages: [], activeRun: null, interrupts: null }),
      ),
    );

    renderWithProviders(<AgentWorkspace />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(workspaceLabels.loadThreadsFailed);
    fireEvent.click(within(alert).getByRole("button", { name: en.shell.retry }));

    expect(await screen.findByRole("textbox", { name: copilotLabels.message })).toBeDefined();
  });

  it("reports an unavailable Agent Definition without loading its threads", async () => {
    renderWithProviders(<AgentWorkspace agentId="retired" />);
    expect(await screen.findByText(workspaceLabels.agentUnavailable)).toBeDefined();
    expect(calls.some((call) => call.url.includes("/api/agents/retired/"))).toBe(false);
  });

  it("blocks access cleanly during Impersonation without firing any agent API requests", () => {
    renderWithProviders(<AgentWorkspace impersonated />);

    expect(screen.getByText(workspaceLabels.impersonationBlockedTitle)).toBeDefined();
    expect(screen.getByText(workspaceLabels.impersonationBlockedDescription)).toBeDefined();
    expect(calls.some((call) => call.url.includes("/api/agents"))).toBe(false);
  });

  it("searches, pins/unpins, archives/restores, and exports threads as Markdown", async () => {
    const path = location.origin + "/api/agents/copilot/chat";
    let threads: Array<{
      id: string;
      title: string;
      updatedAt: string;
      pinnedAt: string | null;
      archivedAt: string | null;
    }> = [
      {
        id: "t-1",
        title: "Weekly audit",
        updatedAt: "2026-12-18T01:00:00.000Z",
        pinnedAt: null,
        archivedAt: null,
      },
      {
        id: "t-2",
        title: "Department review",
        updatedAt: "2026-12-17T22:00:00.000Z",
        pinnedAt: null,
        archivedAt: null,
      },
    ];
    const queries: Array<{ keyword: string | null; archived: string | null }> = [];
    const patches: Array<{ id: string; body: Record<string, unknown> }> = [];
    const createObjectUrl = vi.fn(() => "blob:export-md");
    const revokeObjectUrl = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: createObjectUrl, revokeObjectURL: revokeObjectUrl }),
    );
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    server.use(
      api.get("/api/agents/{agentId}/threads", ({ request, response }) => {
        const url = new URL(request.url);
        const keyword = url.searchParams.get("keyword");
        const archived = url.searchParams.get("archived") ?? "active";
        queries.push({ keyword, archived });
        const filtered = threads
          .filter((item) =>
            archived === "archived" ? item.archivedAt !== null : item.archivedAt === null,
          )
          .filter((item) =>
            keyword ? item.title.toLowerCase().includes(keyword.toLowerCase()) : true,
          )
          .toSorted((a, b) => {
            if (a.pinnedAt && !b.pinnedAt) return -1;
            if (!a.pinnedAt && b.pinnedAt) return 1;
            if (a.pinnedAt && b.pinnedAt) return b.pinnedAt.localeCompare(a.pinnedAt);
            return b.updatedAt.localeCompare(a.updatedAt);
          });
        return response(200).json(filtered);
      }),
      api.patch(
        "/api/agents/{agentId}/threads/{threadId}",
        async ({ params, request, response }) => {
          const body = await request.json();
          patches.push({ id: params.threadId, body });
          threads = threads.map((item) => {
            if (item.id !== params.threadId) return item;
            return {
              ...item,
              ...(body.title !== undefined ? { title: body.title } : {}),
              ...(body.pinned !== undefined
                ? { pinnedAt: body.pinned ? "2026-12-19T00:00:00.000Z" : null }
                : {}),
              ...(body.archived !== undefined
                ? { archivedAt: body.archived ? "2026-12-19T01:00:00.000Z" : null }
                : {}),
            };
          });
          return response(200).json(threads.find((item) => item.id === params.threadId)!);
        },
      ),
      api.untyped.get(
        location.origin + "/api/agents/copilot/threads/t-2/export",
        () =>
          new Response("# Department review\n\nSummary\n", {
            status: 200,
            headers: {
              "Content-Type": "text/markdown; charset=utf-8",
              "Content-Disposition": 'attachment; filename="department-review.md"',
            },
          }),
      ),
      api.untyped.get(path, () =>
        Response.json({ messages: [], activeRun: null, interrupts: null }),
      ),
    );

    renderWithProviders(<AgentWorkspace />);

    const nav = await screen.findByRole("navigation", { name: workspaceLabels.threadsTitle });
    expect(within(nav).getByText("Weekly audit")).toBeDefined();
    expect(within(nav).getByText("Department review")).toBeDefined();

    // Search filters via server keyword query and shows empty state for no matches.
    const search = screen.getByRole("searchbox", { name: workspaceLabels.searchAria });
    fireEvent.change(search, { target: { value: "department" } });
    await waitFor(() => {
      expect(queries.some((q) => q.keyword === "department")).toBe(true);
      expect(within(nav).queryByText("Weekly audit")).toBeNull();
      expect(within(nav).getByText("Department review")).toBeDefined();
    });

    fireEvent.change(search, { target: { value: "nonexistent" } });
    expect(await within(nav).findByText(workspaceLabels.noMatchingThreads)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: workspaceLabels.clearSearch }));
    expect(await within(nav).findByText("Weekly audit")).toBeDefined();

    // Wait for conversation hydration to finish so thread action buttons are enabled.
    const actionBtn = screen.getByRole("button", { name: "Actions for Department review" });
    await waitFor(() => expect(actionBtn.hasAttribute("disabled")).toBe(false));

    // Pin t-2 so it moves to the top with a pin indicator.
    fireEvent.click(actionBtn);
    fireEvent.click(await screen.findByRole("menuitem", { name: workspaceLabels.pin }));
    await waitFor(() => expect(patches).toContainEqual({ id: "t-2", body: { pinned: true } }));
    await waitFor(() => {
      const buttons = within(nav).getAllByRole("button", {
        name: /Weekly audit|Department review/,
      });
      expect(buttons[0]?.textContent).toContain("Department review");
    });
    expect(within(nav).getByText(workspaceLabels.pinned)).toBeDefined();

    // Export t-2 as Markdown.
    fireEvent.click(screen.getByRole("button", { name: "Actions for Department review" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: workspaceLabels.exportMarkdown }));
    await waitFor(() => expect(clicked).toHaveBeenCalledOnce());
    expect(createObjectUrl).toHaveBeenCalledOnce();

    // Unpin t-2.
    fireEvent.click(screen.getByRole("button", { name: "Actions for Department review" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: workspaceLabels.unpin }));
    await waitFor(() => expect(patches).toContainEqual({ id: "t-2", body: { pinned: false } }));

    // Archive t-1, switch to Archived view, and restore it.
    fireEvent.click(screen.getByRole("button", { name: "Actions for Weekly audit" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: workspaceLabels.archive }));
    await waitFor(() => expect(patches).toContainEqual({ id: "t-1", body: { archived: true } }));
    await waitFor(() => expect(within(nav).queryByText("Weekly audit")).toBeNull());

    fireEvent.click(screen.getByRole("radio", { name: workspaceLabels.viewArchived }));
    expect(await within(nav).findByText("Weekly audit")).toBeDefined();
    expect(within(nav).queryByText("Department review")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Actions for Weekly audit" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: workspaceLabels.restore }));
    await waitFor(() => expect(patches).toContainEqual({ id: "t-1", body: { archived: false } }));
    expect(await within(nav).findByText(workspaceLabels.noArchivedThreads)).toBeDefined();

    fireEvent.click(screen.getByRole("radio", { name: workspaceLabels.viewActive }));
    expect(await within(nav).findByText("Weekly audit")).toBeDefined();
  });

  it("uses the active Agent name as message author and deduplicates/filters knowledge citations", async () => {
    const travelHit = {
      knowledgeBaseId: 1,
      documentId: 10,
      documentName: "travel-policy.md",
      sectionId: 71,
      headingPath: ["Travel", "Hotels"],
      ordinal: 2,
      location: { unit: "line" as const, start: 18, end: 35 },
      hybridScore: 0.016,
      rerankScore: 0.81,
      rerankStatus: "applied" as const,
      excerpt: "Shanghai hotel limit is 680 RMB/night.",
    };
    const standaloneHit = {
      ...travelHit,
      sectionId: null,
      headingPath: [],
      documentId: 12,
      documentName: "expenses.txt",
      ordinal: 1,
    };
    const lowNoiseHit = {
      knowledgeBaseId: 1,
      documentId: 11,
      documentName: "it-policy.md",
      ordinal: 1,
      location: { unit: "line" as const, start: 1, end: 15 },
      hybridScore: 0.015,
      rerankScore: 0.0004,
      rerankStatus: "applied" as const,
      excerpt: "Unrelated IT policy chunk.",
    };
    server.use(
      api.get("/api/agents/available", ({ response }) =>
        response(200).json([
          { slug: "copilot", name: "Copilot", description: "" },
          { slug: "policy-helper", name: "Policy Helper", description: "Company policies" },
        ]),
      ),
      api.get("/api/agents/{agentId}/threads", ({ response }) =>
        response(200).json([
          {
            id: "policy-thread",
            title: "Travel question",
            updatedAt: "2026-12-23T01:00:00.000Z",
            pinnedAt: null,
            archivedAt: null,
          },
        ]),
      ),
      api.untyped.get(location.origin + "/api/agents/policy-helper/chat", () =>
        Response.json({
          messages: [
            {
              role: "assistant",
              id: "ans-1",
              parts: [
                {
                  type: "tool-call",
                  name: "searchKnowledgeBase",
                  id: "kb-1",
                  state: "complete",
                  arguments: '{"query":"hotel"}',
                  resultMetadata: {
                    sources: [
                      { ...travelHit, ordinal: 1, rerankScore: 0.2 },
                      standaloneHit,
                      lowNoiseHit,
                    ],
                  },
                },
                {
                  type: "tool-call",
                  name: "searchKnowledgeBase",
                  id: "kb-2",
                  state: "complete",
                  arguments: '{"query":"shanghai"}',
                  resultMetadata: {
                    sources: [travelHit, standaloneHit, { ...standaloneHit, ordinal: 2 }],
                  },
                },
                {
                  type: "text",
                  content: "Hotel limit is 680 RMB/night.",
                },
              ],
            },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
    );

    renderWithProviders(<AgentWorkspace agentId="policy-helper" />);
    await screen.findByText("Hotel limit is 680 RMB/night.");
    expect(screen.getAllByText("Policy Helper").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(copilotLabels.title)).toBeNull();
    const sourceGroups = screen.getAllByRole("group", { name: en.agent.knowledge.sources });
    expect(sourceGroups).toHaveLength(1);
    expect(within(sourceGroups[0]!).getAllByText("travel-policy.md")).toHaveLength(1);
    expect(
      within(sourceGroups[0]!).getByRole("button", {
        name: /travel-policy.md.*Chunk 2.*Travel > Hotels/,
      }),
    ).toBeDefined();
    expect(within(sourceGroups[0]!).queryByText("it-policy.md")).toBeNull();
    expect(within(sourceGroups[0]!).getAllByText("expenses.txt")).toHaveLength(2);
  });
});
