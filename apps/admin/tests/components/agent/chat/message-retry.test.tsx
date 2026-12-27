// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { chat, fakeText, toServerSentEventsResponse } from "@tenson/agent/testing";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentConversationView } from "@/components/agent/chat/chat-core";
import en from "@/i18n/messages/en-US";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";
import { base, ready, candidates } from "../attachments/attachment-fixtures";
const { agentAttachmentCapabilities, agentCapabilities, api, server } = await vi.hoisted(
  () => import("../../../support/api-server"),
);

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  Link: ({ children, to, ...props }: { children?: ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouter: (options?: { warn?: boolean }) =>
    options?.warn === false ? undefined : { navigate: vi.fn() },
}));

const hasPermission = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/lib/auth/authz", () => ({
  useAuthz: () => ({ userId: "u-1", isSuperAdmin: true, permissions: [] }),
  useHasPermission: hasPermission,
}));

const labels = en.shell.copilot;
const chatPath = location.origin + "/api/agents/copilot/chat";

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  hasPermission.mockReturnValue(true);
  unbind = bindTestRegionalPreferences();
  server.use(agentAttachmentCapabilities(), agentCapabilities());
});

afterEach(() => {
  cleanup();
  unbind();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderConversation(threadId = "t-retry", layout: "drawer" | "workspace" = "workspace") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AgentConversationView threadId={threadId} layout={layout} onBusyChange={() => {}} />
      </IntlProvider>
    </QueryClientProvider>,
  );
}

function streamText(runId: string, threadId: string, text: string) {
  const adapter = fakeText();
  adapter.setResponses([{ text }]);
  return toServerSentEventsResponse(chat({ adapter, threadId, runId, messages: [] }));
}

describe("Message edit & resend and regenerate latest reply", () => {
  it.each([
    { canRead: false, available: true, visible: false },
    { canRead: true, available: false, visible: false },
    { canRead: true, available: true, visible: true },
  ])(
    "targets the last rendered answer when document access is $canRead and availability is $available",
    async ({ canRead, available, visible }) => {
      hasPermission.mockReturnValue(canRead);
      const file = {
        fileId: 7,
        filename: "brief.pdf",
        sizeBytes: 10,
        kind: "pdf",
        mimeType: "application/pdf",
      };
      server.use(
        api.untyped.get(chatPath, () =>
          Response.json({
            messages: [
              {
                role: "user",
                id: "u1",
                parts: [{ type: "text", content: "Question" }],
                metadata: { attachments: [available ? file : { unavailable: true }] },
              },
              {
                role: "assistant",
                id: "a1",
                parts: [{ type: "text", content: "Earlier visible answer" }],
              },
              {
                role: "assistant",
                id: "a2",
                parts: [
                  {
                    type: "tool-call",
                    name: "readAttachment",
                    arguments: "{}",
                    id: "t1",
                    state: "complete",
                    resultMetadata: {
                      messageId: "u1",
                      fileIndex: 1,
                      status: "read",
                      positions: [1],
                      unit: "page",
                      complete: true,
                    },
                  },
                  { type: "tool-result", toolCallId: "t1", state: "complete", content: "{}" },
                ],
              },
            ],
            activeRun: null,
            interrupts: null,
          }),
        ),
      );
      renderConversation();
      const first = await screen.findByText("Earlier visible answer");
      const button = screen.getByRole("button", { name: labels.regenerate });
      const location = screen.queryByLabelText(labels.documentSource.label);
      expect(Boolean(location)).toBe(visible);
      expect(button.closest('[data-slot="message-content"]')?.contains(location ?? first)).toBe(
        true,
      );
      expect(screen.getAllByText(labels.title)).toHaveLength(1);
    },
  );

  it("regenerates only the latest assistant reply with explicit action payload", async () => {
    const sent: Array<Record<string, unknown>> = [];
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({
          messages: [
            { role: "user", id: "u-1", parts: [{ type: "text", content: "First question" }] },
            { role: "assistant", id: "a-1", parts: [{ type: "text", content: "First answer" }] },
            { role: "user", id: "u-2", parts: [{ type: "text", content: "Second question" }] },
            { role: "assistant", id: "a-2", parts: [{ type: "text", content: "Second answer" }] },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
      api.untyped.post(chatPath, async ({ request }) => {
        const body = (await request.json()) as {
          runId: string;
          threadId: string;
          forwardedProps?: Record<string, unknown>;
        };
        sent.push(body);
        return streamText(body.runId, body.threadId, "Regenerated second answer");
      }),
    );

    renderConversation();
    await screen.findByText("Second answer");

    const regenButtons = screen.getAllByRole("button", { name: labels.regenerate });
    expect(regenButtons).toHaveLength(1);
    expect(regenButtons[0]!.hasAttribute("disabled")).toBe(false);

    fireEvent.click(regenButtons[0]!);

    expect(await screen.findByText("Regenerated second answer")).toBeDefined();
    expect(screen.queryByText("Second answer")).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.forwardedProps).toMatchObject({
      action: "regenerate",
      targetMessageId: "u-2",
    });
  });

  it("edits a user message inline, allows cancel, and resends with truncation", async () => {
    const sent: Array<{
      messages: Array<{ id: string; role: string; content: string }>;
      forwardedProps?: Record<string, unknown>;
    }> = [];
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({
          messages: [
            { role: "user", id: "u-1", parts: [{ type: "text", content: "Original Q1" }] },
            { role: "assistant", id: "a-1", parts: [{ type: "text", content: "Original A1" }] },
            { role: "user", id: "u-2", parts: [{ type: "text", content: "Original Q2" }] },
            { role: "assistant", id: "a-2", parts: [{ type: "text", content: "Original A2" }] },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
      api.untyped.post(chatPath, async ({ request }) => {
        const body = (await request.json()) as {
          runId: string;
          threadId: string;
          messages: Array<{ id: string; role: string; content: string }>;
          forwardedProps?: Record<string, unknown>;
        };
        sent.push(body);
        return streamText(body.runId, body.threadId, "Updated A1");
      }),
    );

    renderConversation();
    await screen.findByText("Original A2");

    const editButtons = screen.getAllByRole("button", { name: labels.editMessage });
    expect(editButtons).toHaveLength(2);

    // Open then cancel leaves messages intact.
    fireEvent.click(editButtons[0]!);
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: labels.editMessage });
    expect(editor.value).toBe("Original Q1");
    fireEvent.change(editor, { target: { value: "Temporary draft" } });
    fireEvent.click(screen.getByRole("button", { name: labels.cancel }));
    expect(screen.getByText("Original Q1")).toBeDefined();
    expect(sent).toHaveLength(0);

    // Edit and resend Q1.
    fireEvent.click(screen.getAllByRole("button", { name: labels.editMessage })[0]!);
    const reopened = screen.getByRole("textbox", { name: labels.editMessage });
    fireEvent.change(reopened, { target: { value: "Edited Q1" } });
    fireEvent.click(screen.getByRole("button", { name: labels.saveAndResend }));

    expect(await screen.findByText("Updated A1")).toBeDefined();
    expect(screen.getByText("Edited Q1")).toBeDefined();
    expect(screen.queryByText("Original Q2")).toBeNull();
    expect(screen.queryByText("Original A2")).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.forwardedProps).toMatchObject({ action: "edit", targetMessageId: "u-1" });
    expect(sent[0]?.messages).toEqual([{ id: "u-1", role: "user", content: "Edited Q1" }]);
  });

  it("disables edit on messages before a committed approval boundary while allowing later turns", async () => {
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({
          messages: [
            { role: "user", id: "u-1", parts: [{ type: "text", content: "Disable bob" }] },
            {
              role: "assistant",
              id: "a-1",
              metadata: { approvalBoundary: true },
              parts: [{ type: "text", content: "Bob disabled after approval." }],
            },
            { role: "user", id: "u-2", parts: [{ type: "text", content: "Summarize status" }] },
            { role: "assistant", id: "a-2", parts: [{ type: "text", content: "Summary ready." }] },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
    );

    renderConversation("t-approved");
    await screen.findByText("Summary ready.");

    const editButtons = screen.getAllByRole("button", { name: labels.editMessage });
    expect(editButtons).toHaveLength(2);
    expect(editButtons[0]!.hasAttribute("disabled")).toBe(true);
    expect(editButtons[0]!.getAttribute("title")).toBe(labels.editBlockedByApproval);
    expect(editButtons[1]!.hasAttribute("disabled")).toBe(false);

    const regenButton = screen.getByRole("button", { name: labels.regenerate });
    expect(regenButton.hasAttribute("disabled")).toBe(false);
  });

  it("disables edit and regenerate while streaming or when an approval interrupt is pending", async () => {
    const releaseStream = Promise.withResolvers<void>();
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({
          messages: [
            { role: "user", id: "u-1", parts: [{ type: "text", content: "Question" }] },
            { role: "assistant", id: "a-1", parts: [{ type: "text", content: "Answer" }] },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
      api.untyped.post(chatPath, async () => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "RUN_STARTED", threadId: "t-busy", runId: "r-live" })}\n\n`,
              ),
            );
            await releaseStream.promise;
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "TEXT_MESSAGE_START", messageId: "m-live", role: "assistant" })}\n\n`,
              ),
            );
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", messageId: "m-live", delta: "Done" })}\n\n`,
              ),
            );
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "TEXT_MESSAGE_END", messageId: "m-live" })}\n\n`,
              ),
            );
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: "RUN_FINISHED", threadId: "t-busy", runId: "r-live" })}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
      }),
    );

    renderConversation("t-busy");
    await screen.findByText("Answer");

    fireEvent.click(screen.getByRole("button", { name: labels.regenerate }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: labels.editMessage }).hasAttribute("disabled"),
      ).toBe(true);
    });
    releaseStream.resolve();
    expect(await screen.findByText("Done")).toBeDefined();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: labels.regenerate }).hasAttribute("disabled")).toBe(
        false,
      );
    });
  });

  it("rolls back optimistic truncation and displays conflict notice on 409 APPROVAL_BOUNDARY_CONFLICT", async () => {
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({
          messages: [
            { role: "user", id: "u-1", parts: [{ type: "text", content: "Keep me Q1" }] },
            { role: "assistant", id: "a-1", parts: [{ type: "text", content: "Keep me A1" }] },
            { role: "user", id: "u-2", parts: [{ type: "text", content: "Keep me Q2" }] },
            { role: "assistant", id: "a-2", parts: [{ type: "text", content: "Keep me A2" }] },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
      api.untyped.post(chatPath, () =>
        Response.json({ reasonCode: "APPROVAL_BOUNDARY_CONFLICT" }, { status: 409 }),
      ),
    );

    renderConversation("t-conflict");
    await screen.findByText("Keep me A2");

    fireEvent.click(screen.getAllByRole("button", { name: labels.editMessage })[0]!);
    fireEvent.change(screen.getByRole("textbox", { name: labels.editMessage }), {
      target: { value: "Try overwrite" },
    });
    fireEvent.click(screen.getByRole("button", { name: labels.saveAndResend }));

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain(labels.editBlockedByApproval);
    expect(screen.getByText("Keep me Q1")).toBeDefined();
    expect(screen.getByText("Keep me A2")).toBeDefined();
  });

  it("shows Regenerate on the latest visible assistant message even when it contains only a tool card", async () => {
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({
          messages: [
            { role: "user", id: "u-tool", parts: [{ type: "text", content: "Show departments" }] },
            {
              role: "assistant",
              id: "a-tool-only",
              parts: [
                {
                  type: "tool-call",
                  id: "tc-dept",
                  name: "getDepartmentTree",
                  arguments: "{}",
                  state: "complete",
                },
                {
                  type: "tool-result",
                  toolCallId: "tc-dept",
                  content: JSON.stringify({ found: true, totalDepartments: 2, totalUsers: 5 }),
                  state: "complete",
                },
              ],
            },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
    );

    renderConversation("t-tool-only");
    expect(await screen.findByText("2 visible Departments, 5 Users")).toBeDefined();
    const regenButton = screen.getByRole("button", { name: labels.regenerate });
    expect(regenButton.hasAttribute("disabled")).toBe(false);
  });
});

it.each(["workspace", "drawer"] as const)(
  "previews a located knowledge citation in the %s",
  async (layout) => {
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({
          messages: [
            { role: "user", id: "prior", parts: [{ type: "text", content: "Prior question" }] },
            { role: "assistant", id: "approved", metadata: { approvalBoundary: true }, parts: [] },
            { role: "user", id: "question", parts: [{ type: "text", content: "Question" }] },
            {
              role: "assistant",
              id: "answer",
              parts: [{ type: "text", content: "Earlier answer" }],
            },
            {
              role: "assistant",
              id: "reply",
              parts: [
                {
                  type: "tool-call",
                  name: "searchKnowledgeBase",
                  id: "lookup",
                  state: "complete",
                  arguments: "{}",
                  resultMetadata: {
                    sources: [
                      {
                        knowledgeBaseId: 1,
                        documentId: 4,
                        documentName: "Policy.pdf",
                        ordinal: 2,
                        location: { unit: "page", start: 5, end: 6 },
                        excerpt: "Staff entitlement",
                        hybridScore: 0.032,
                        rerankScore: 0.96,
                        rerankStatus: "applied",
                      },
                    ],
                  },
                },
                { type: "tool-result", toolCallId: "lookup", state: "complete", content: "{}" },
              ],
            },
            { role: "assistant", id: "hidden", parts: [{ type: "text", content: "  " }] },
          ],
          activeRun: null,
          interrupts: null,
        }),
      ),
    );
    renderConversation("kb-citation", layout);
    const source = await screen.findByRole("button", { name: /Policy.pdf.*Page 5–6/ });
    const edits = screen.getAllByRole("button", { name: labels.editMessage });
    expect(edits.map((button) => button.hasAttribute("disabled"))).toEqual([true, false]);
    const regenerate = screen.getByRole("button", { name: labels.regenerate });
    expect(regenerate.hasAttribute("disabled")).toBe(false);
    expect(regenerate.closest('[data-slot="message-content"]')?.contains(source)).toBe(true);
    expect(screen.queryByText("Staff entitlement")).toBeNull();
    fireEvent.click(source);
    expect(await screen.findByText("Staff entitlement")).toBeDefined();
    fireEvent.click(source);
    expect(screen.queryByText("Staff entitlement")).toBeNull();
  },
);

async function renderBusyConversation(kind: string) {
  const sent: unknown[] = [];
  server.use(
    api.untyped.get(chatPath, () =>
      Response.json({
        messages: [
          { role: "user", id: "u1", parts: [{ type: "text", content: "Previous Q" }] },
          { role: "assistant", id: "a1", parts: [{ type: "text", content: "Previous A" }] },
        ],
        activeRun: null,
        interrupts: null,
      }),
    ),
    api.untyped.post(chatPath, async ({ request }) => {
      sent.push(await request.json());
      return Response.json({ reasonCode: "THREAD_BUSY" }, { status: 409 });
    }),
    api.get(`${base}/candidates`, ({ response }) =>
      response(200).json({ items: candidates, total: 2, page: 1, pageSize: 10 }),
    ),
    api.post(`${base}/candidates/check`, ({ response }) =>
      response(200).json(candidates.map(({ fileId }) => ({ fileId, ...ready }))),
    ),
  );
  renderConversation("test-busy-" + kind);
  await screen.findByText("Previous A");
  const textbox = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: labels.message,
  });
  return { sent, textbox };
}

async function expectBusyTurn(sent: unknown[]) {
  await screen.findByText(labels.retryBusy);
  expect(sent).toHaveLength(1);
  expect(screen.getByText("Previous A")).toBeDefined();
}

it("restores the turn and reports THREAD_BUSY for regeneration", async () => {
  const { sent } = await renderBusyConversation("regenerate");

  fireEvent.click(screen.getByRole("button", { name: labels.regenerate }));
  await expectBusyTurn(sent);
});

it("restores the original question after THREAD_BUSY for an edit", async () => {
  const { sent } = await renderBusyConversation("edit");

  fireEvent.click(screen.getByRole("button", { name: labels.editMessage }));
  const editor = screen.getByRole("textbox", { name: labels.editMessage });
  fireEvent.change(editor, { target: { value: "Edited Q" } });
  fireEvent.click(screen.getByRole("button", { name: labels.saveAndResend }));
  await expectBusyTurn(sent);

  expect(screen.getByText("Previous Q")).toBeDefined();
  expect(screen.queryByRole("textbox", { name: labels.editMessage })).toBeNull();
  expect(screen.queryByText("Edited Q")).toBeNull();
  expect(sent[0]).toMatchObject({ forwardedProps: { action: "edit" } });
});

it("preserves a plain draft after THREAD_BUSY", async () => {
  const { sent, textbox } = await renderBusyConversation("plain");
  fireEvent.change(textbox, { target: { value: "Keep my question" } });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  await expectBusyTurn(sent);
  expect(textbox.value).toBe("Keep my question");
});

it("preserves the draft and attachment order after THREAD_BUSY", async () => {
  const { sent, textbox } = await renderBusyConversation("with-files");
  fireEvent.change(textbox, { target: { value: "Keep my question" } });

  fireEvent.click(await screen.findByRole("button", { name: labels.addAttachment }));
  fireEvent.click(await screen.findByRole("menuitem", { name: labels.availableFiles }));
  for (const id of [42, 41])
    fireEvent.click(await screen.findByRole("checkbox", { name: new RegExp("item-" + id) }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm selection" }));
  await waitFor(() => expect(screen.getAllByText(/Ready to send/)).toHaveLength(2));
  fireEvent.click(screen.getByRole("button", { name: labels.send }));
  await expectBusyTurn(sent);
  expect(textbox.value).toBe("Keep my question");
  expect(sent[0]).toMatchObject({ forwardedProps: { attachmentIds: [42, 41] } });
  expect(screen.getAllByText(/Ready to send/).map((el) => el.closest("li")?.textContent)).toEqual([
    expect.stringContaining("item-42"),
    expect.stringContaining("item-41"),
  ]);
});

it.each([
  { name: "delegate_research", resultMetadata: { delegations: [] } },
  { name: "searchKnowledgeBase", resultMetadata: { sources: [] } },
])(
  "leaves regenerate on the earlier answer when $name has no visible result",
  async ({ name, resultMetadata }) => {
    const messages = [
      { role: "user", id: "u1", parts: [{ type: "text", content: "Question" }] },
      { role: "assistant", id: "a1", parts: [{ type: "text", content: "Earlier answer" }] },
      {
        role: "assistant",
        id: "a2",
        parts: [
          { type: "tool-call", name, id: "t1", state: "complete", arguments: "{}", resultMetadata },
          { type: "tool-result", toolCallId: "t1", state: "complete", content: "{}" },
        ],
      },
    ];
    server.use(
      api.untyped.get(chatPath, () =>
        Response.json({ messages, activeRun: null, interrupts: null }),
      ),
    );
    renderConversation();
    const answer = await screen.findByText("Earlier answer");
    const regenerate = screen.getByRole("button", { name: labels.regenerate });
    expect(regenerate.closest('[data-slot="message-content"]')?.contains(answer)).toBe(true);
  },
);

it("shows bounded sandbox output and offers only released files in chat history", async () => {
  const resultMetadata = {
    language: "python",
    ok: true,
    timedOut: false,
    exitCode: 0,
    stdout: "answer 42",
    stderr: "",
    truncated: true,
    threadId: "t-retry",
    messageId: crypto.randomUUID(),
    files: [
      {
        fileId: 2,
        filename: "report.txt",
        mimeType: "text/plain",
        kind: "text",
        sizeBytes: 4,
        status: "ready",
      },
    ],
  };
  const messages = [
    { id: "u", role: "user", parts: [{ type: "text", content: "Analyze" }] },
    {
      id: "a",
      role: "assistant",
      parts: [
        {
          type: "tool-call",
          name: "runSkillScript",
          id: "t1",
          state: "complete",
          arguments: "{}",
          resultMetadata: {
            ...resultMetadata,
            toolCallId: "t1",
            durationMs: 109,
            outputBytes: 9,
            outputFileCount: 1,
            outputFileIds: [2],
            skillSlug: "weekly-report",
            scriptPath: "scripts/weekly.py",
          },
        },
        { type: "tool-result", toolCallId: "t1", state: "complete", content: "{}" },
        {
          type: "tool-call",
          name: "runCode",
          id: "t2",
          state: "complete",
          arguments: "{}",
          resultMetadata: {
            ...resultMetadata,
            ok: false,
            timedOut: true,
            stdout: "",
            truncated: false,
            files: [],
          },
        },
        { type: "tool-result", toolCallId: "t2", state: "complete", content: "{}" },
      ],
    },
  ];
  server.use(
    api.untyped.get(chatPath, () => Response.json({ messages, activeRun: null, interrupts: null })),
  );
  renderConversation();
  expect(await screen.findByText("Execution completed")).toBeTruthy();
  expect(screen.getByText("weekly-report")).toBeTruthy();
  expect(screen.getByText("scripts/weekly.py")).toBeTruthy();
  expect(screen.getByText("Execution timed out")).toBeTruthy();
  expect(screen.getByText("Output truncated")).toBeTruthy();
  fireEvent.click(screen.getByText("Standard output"));
  expect(screen.getByText("answer 42")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Download.*report.txt/ })).toBeTruthy();
});
