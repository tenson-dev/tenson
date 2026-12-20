// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { approvalSchema, toolDefinition } from "@tenson/agent/client";
import { chat, fakeText, toServerSentEventsResponse } from "@tenson/agent/testing";
import {
  createNoticeDraftProposal,
  scheduledJobRunProposal,
  updateNoticeDraftProposal,
} from "@tenson/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { NoticeDraftResult, ScheduledJobRunResult } from "@/components/agent/job-notice-tools";
import { CommandMenu } from "@/components/command-menu";
import messages from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/color-scheme";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { agentAttachmentCapabilities, agentCapabilities, api, server } = await vi.hoisted(
  () => import("../../support/api-server"),
);
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  useRouter: () => ({ navigate }),
}));
vi.mock("@/lib/authz", () => ({
  useAuthz: () => ({ isSuperAdmin: true, permissions: [] }),
  useHasPermission: () => mockHasPermission(),
}));
vi.mock("@/i18n/preferences-provider", () => ({
  useAdminPreferences: () => ({ locale: "en-US", pending: false }),
}));

const labels = messages.shell.copilot;
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const mockHasPermission = vi.hoisted(() => vi.fn(() => true));

beforeAll(async () => {
  await import("@/components/agent/copilot");
}, 30_000);

beforeEach(() => {
  server.use(agentAttachmentCapabilities(), agentCapabilities());
  server.use(
    api.get("/api/auth-config", ({ response }) =>
      response(200).json({
        captcha: { provider: "none", siteKey: null },
        aiEnabled: true as const,
      }),
    ),
    api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json([])),
    api.untyped.get(location.origin + "/api/agents/copilot/chat", () =>
      Response.json({ messages: [], interrupts: null, activeRun: null }),
    ),
  );
  return bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  client.clear();
  navigate.mockClear();
  mockHasPermission.mockReturnValue(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

function openCopilot() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  render(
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
    </QueryClientProvider>,
  );
}

it("renders Scheduled Job run approval card with bounded reason editing, diff preview, and reject reason", async () => {
  const adapter = fakeText();
  const proposal = {
    jobId: 42,
    jobName: "Daily Cleanup",
    jobGroup: "system",
    handlerKey: "cleanup-expired-exports",
    reason: "Initial retry",
  };
  adapter.setResponses([
    { toolCalls: [{ name: "triggerScheduledJobRun", input: proposal }] },
    { text: "Rejected" },
  ]);
  const answers: unknown[] = [];
  server.use(
    api.untyped.post(location.origin + "/api/agents/copilot/chat", async ({ request }) => {
      const { threadId, runId, resume } = (await request.json()) as {
        threadId: string;
        runId: string;
        resume?: unknown[];
      };
      if (resume?.length) answers.push(...resume);
      const tool = toolDefinition({
        ...scheduledJobRunProposal,
        needsApproval: true,
        approvalSchema,
      }).server(() => ({}));
      return toServerSentEventsResponse(
        chat({
          adapter,
          threadId,
          runId,
          messages: [{ role: "user", content: "Run daily cleanup" }],
          tools: [tool],
        }),
      );
    }),
  );

  openCopilot();
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));
  fireEvent.change(await screen.findByRole("textbox", { name: labels.message }), {
    target: { value: "Run daily cleanup" },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));

  expect(await screen.findByText(labels.jobRun.review)).toBeDefined();
  expect(screen.getByText(/Daily Cleanup/)).toBeDefined();

  const noteInput = screen.getByRole("textbox", { name: labels.jobRun.note });
  fireEvent.change(noteInput, { target: { value: "Confirmed retry" } });
  expect(screen.getByText("Initial retry").tagName).toBe("DEL");
  expect(screen.getByText("Confirmed retry").tagName).toBe("INS");

  const decisionReason = screen.getByRole("textbox", { name: labels.decisionReason });
  fireEvent.change(decisionReason, { target: { value: "Wait until tonight" } });
  fireEvent.click(screen.getByRole("button", { name: labels.reject }));

  await screen.findByText("Rejected");
  expect(answers).toMatchObject([
    {
      status: "resolved",
      payload: { approved: false, payload: { reason: "Wait until tonight" } },
    },
  ]);
});

it("renders Notice draft approval card for create and approves with edited title/content", async () => {
  const adapter = fakeText();
  const proposal = {
    title: "Maintenance Notice",
    noticeType: "notice" as const,
    content: "System maintenance at 02:00 UTC.",
  };
  adapter.setResponses([
    { toolCalls: [{ name: "createNoticeDraft", input: proposal }] },
    { text: "Created" },
  ]);
  const answers: unknown[] = [];
  server.use(
    api.untyped.post(location.origin + "/api/agents/copilot/chat", async ({ request }) => {
      const { threadId, runId, resume } = (await request.json()) as {
        threadId: string;
        runId: string;
        resume?: unknown[];
      };
      if (resume?.length) answers.push(...resume);
      const tool = toolDefinition({
        ...createNoticeDraftProposal,
        needsApproval: true,
        approvalSchema,
      }).server(() => ({}));
      return toServerSentEventsResponse(
        chat({
          adapter,
          threadId,
          runId,
          messages: [{ role: "user", content: "Draft a maintenance notice" }],
          tools: [tool],
        }),
      );
    }),
  );

  openCopilot();
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));
  fireEvent.change(await screen.findByRole("textbox", { name: labels.message }), {
    target: { value: "Draft a maintenance notice" },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));

  expect(await screen.findByText(labels.noticeDraft.createReview)).toBeDefined();
  expect(screen.getByText(labels.noticeDraft.draftBadge)).toBeDefined();
  expect(screen.getByText(labels.noticeDraft.draftWarning)).toBeDefined();

  const titleInput = screen.getByRole("textbox", { name: labels.noticeDraft.title });
  const contentInput = screen.getByRole("textbox", { name: labels.noticeDraft.content });
  fireEvent.change(titleInput, { target: { value: "Updated Maintenance Notice" } });
  fireEvent.change(contentInput, { target: { value: "Maintenance starts at 03:00 UTC." } });

  fireEvent.click(screen.getByRole("button", { name: labels.approve }));
  await screen.findByText("Created");
  expect(answers).toMatchObject([
    {
      status: "resolved",
      payload: {
        approved: true,
        payload: {},
        editedArgs: {
          title: "Updated Maintenance Notice",
          noticeType: "notice",
          content: "Maintenance starts at 03:00 UTC.",
        },
      },
    },
  ]);
});

it("renders Notice draft update approval card with target ID, before/after diff, and disables submit when required fields are blank", async () => {
  const adapter = fakeText();
  const proposal = {
    noticeId: 8,
    expectedUpdatedAt: "2026-01-01T00:00:00.123Z",
    currentTitle: "Old Draft Title",
    currentNoticeType: "notice" as const,
    currentContent: "Old Body Content",
    title: "Draft V2",
    noticeType: "announcement" as const,
    content: "Body V2",
  };
  adapter.setResponses([
    { toolCalls: [{ name: "updateNoticeDraft", input: proposal }] },
    { text: "Updated" },
  ]);
  const answers: unknown[] = [];
  server.use(
    api.untyped.post(location.origin + "/api/agents/copilot/chat", async ({ request }) => {
      const { threadId, runId, resume } = (await request.json()) as {
        threadId: string;
        runId: string;
        resume?: unknown[];
      };
      if (resume?.length) answers.push(...resume);
      const tool = toolDefinition({
        ...updateNoticeDraftProposal,
        needsApproval: true,
        approvalSchema,
      }).server(() => ({}));
      return toServerSentEventsResponse(
        chat({
          adapter,
          threadId,
          runId,
          messages: [{ role: "user", content: "Update draft 8" }],
          tools: [tool],
        }),
      );
    }),
  );

  openCopilot();
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(await screen.findByText(labels.open));
  fireEvent.change(await screen.findByRole("textbox", { name: labels.message }), {
    target: { value: "Update draft 8" },
  });
  fireEvent.click(screen.getByRole("button", { name: labels.send }));

  expect(await screen.findByText(labels.noticeDraft.updateReview)).toBeDefined();
  expect(screen.getByText(labels.noticeDraft.targetNotice)).toBeDefined();
  expect(screen.getByText(/Old Draft Title \(#8\)/)).toBeDefined();
  expect(screen.getByText("Old Draft Title", { selector: "del" })).toBeDefined();
  expect(screen.getByText("Draft V2", { selector: "ins" })).toBeDefined();
  expect(screen.getByText("Old Body Content", { selector: "del" })).toBeDefined();
  expect(screen.getByText("Body V2", { selector: "ins" })).toBeDefined();

  const titleInput = screen.getByRole("textbox", { name: labels.noticeDraft.title });
  fireEvent.change(titleInput, { target: { value: "   " } });
  expect(screen.getByRole("button", { name: labels.approve }).hasAttribute("disabled")).toBe(true);

  fireEvent.change(titleInput, { target: { value: "Draft V3" } });
  fireEvent.click(screen.getByRole("button", { name: labels.approve }));
  await screen.findByText("Updated");
  expect(answers).toMatchObject([
    {
      status: "resolved",
      payload: {
        approved: true,
        payload: {},
        editedArgs: {
          noticeId: 8,
          expectedUpdatedAt: "2026-01-01T00:00:00.123Z",
          currentTitle: "Old Draft Title",
          currentNoticeType: "notice",
          currentContent: "Old Body Content",
          title: "Draft V3",
          noticeType: "announcement",
          content: "Body V2",
        },
      },
    },
  ]);
});

it("renders receipt cards with audit trace ID and hides link when lacking audit permission", () => {
  mockHasPermission.mockReturnValue(false);
  const { rerender } = render(
    <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
      <ScheduledJobRunResult
        part={{
          type: "tool-call",
          id: "c1",
          name: "triggerScheduledJobRun",
          arguments: "{}",
          state: "complete",
        }}
        result={{
          type: "tool-result",
          toolCallId: "c1",
          content: "{}",
          state: "complete",
          metadata: {
            jobId: 42,
            jobName: "Daily Cleanup",
            bullJobId: "bull-1",
            interruptId: "int-job-1",
          },
        }}
      />
    </IntlProvider>,
  );
  expect(screen.getByText(/Daily Cleanup/)).toBeDefined();
  expect(screen.getByText(/int-job-1/)).toBeDefined();
  expect(screen.queryByRole("link")).toBeNull();

  rerender(
    <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
      <NoticeDraftResult
        mode="create"
        result={{
          type: "tool-result",
          toolCallId: "c2",
          content: "{}",
          state: "complete",
          outcome: "denied",
        }}
      />
    </IntlProvider>,
  );
  expect(screen.getByText(labels.noticeDraft.declined)).toBeDefined();
  mockHasPermission.mockReturnValue(true);
});
