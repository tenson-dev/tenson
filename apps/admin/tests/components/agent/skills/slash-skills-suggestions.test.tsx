// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { chat, fakeText, toServerSentEventsResponse } from "@tenson/agent/testing";
import { PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAttachmentComposer } from "@/components/agent/attachments/attachment-composer";
import { ScheduleLaunch } from "@/components/agent/automations/schedule-launch";
import Copilot from "@/components/agent/chat/copilot";
import { AgentWorkspace } from "@/components/agent/chat/workspace";
import en from "@/i18n/messages/en-US";
import { AuthzProvider, type AuthzMe } from "@/lib/auth/authz";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/layout/color-scheme";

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

vi.mock("@/i18n/preferences-provider", () => ({
  useAdminPreferences: () => ({ locale: "en-US", pending: false }),
}));

const labels = en.shell.copilot;

function makeAuthz(
  permissions: readonly PermissionCode[],
  options?: { isSuperAdmin?: boolean },
): AuthzMe {
  return {
    userId: "u-1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: options?.isSuperAdmin ?? false,
    permissions: [...permissions],
    dataScopes: [],
    roleCodes: ["member"],
  };
}

function renderApp(node: ReactNode, authz: AuthzMe) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AuthzProvider initialAuthz={authz}>
        <IntlProvider locale="en-US" messages={en} timeZone="UTC">
          <AdminColorSchemeContext value={createAdminColorScheme("light")}>
            {node}
          </AdminColorSchemeContext>
        </IntlProvider>
      </AuthzProvider>
    </QueryClientProvider>,
  );
}

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
  server.use(
    api.get("/api/agents/{agentId}/prompts", ({ response }) =>
      response(200).json({ prompts: [], authNeeded: [] }),
    ),
    agentCapabilities(),
    agentAttachmentCapabilities(),
    api.get("/api/agents/{agentId}/threads", ({ response }) => response(200).json([])),
    api.untyped.get(`${location.origin}/api/agents/copilot/chat`, () =>
      Response.json({ messages: [], runs: [] }),
    ),
  );
});

afterEach(() => {
  cleanup();
  unbind();
  navigate.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Slash Agent Skill picker in shared composer", () => {
  it("opens on /, filters by name and description, supports keyboard navigation, Esc dismiss, and removable chip submission", async () => {
    server.use(
      api.get("/api/agents/{agentId}/skills", ({ response }) =>
        response(200).json([
          {
            name: "dept-audit-export",
            description: "Department compliance checks for banned users",
          },
          {
            name: "release-checklist",
            description: "Pre-release verification steps for operators",
          },
        ]),
      ),
    );
    const onSend = vi.fn(async () => ({ accepted: true, clearSkill: true }));
    renderApp(
      <AgentAttachmentComposer
        agentId="copilot"
        threadId="thread-1"
        onSend={onSend}
        onSendAttachments={vi.fn(async () => ({ accepted: false as const }))}
        loading={false}
        streaming={false}
        onStop={vi.fn()}
        labels={{ message: "Message", send: "Send", stop: "Stop" }}
      />,
      makeAuthz([PERMISSIONS.AGENT_CHAT]),
    );

    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

    // Does not fetch skills or open popover for normal text or URLs.
    fireEvent.change(box, { target: { value: "Check https://example.com/status" } });
    expect(screen.queryByRole("listbox", { name: labels.skills.pickerLabel })).toBeNull();
    expect(calls.some((req) => req.url.endsWith("/api/agents/copilot/skills"))).toBe(false);

    // Typing / at start opens the popover and loads authorized skills.
    fireEvent.change(box, { target: { value: "/" } });
    const listbox = await screen.findByRole("listbox", { name: labels.skills.pickerLabel });
    expect(box.getAttribute("role")).toBe("combobox");
    expect(box.getAttribute("aria-expanded")).toBe("true");
    const options = await within(listbox).findAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");

    // ArrowDown moves selection to second skill, ArrowUp moves back, ArrowDown again selects second.
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(within(listbox).getAllByRole("option")[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(within(listbox).getAllByRole("option")[0]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(box, { key: "ArrowDown" });

    // Esc dismisses popover without deleting typed text.
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: labels.skills.pickerLabel })).toBeNull();
    expect(box.value).toBe("/");

    // Filter by description keyword after whitespace.
    fireEvent.change(box, { target: { value: "Please run /compliance" } });
    const filteredList = await screen.findByRole("listbox", { name: labels.skills.pickerLabel });
    const filteredOptions = await within(filteredList).findAllByRole("option");
    expect(filteredOptions).toHaveLength(1);
    expect(filteredOptions[0]!.textContent).toContain("dept-audit-export");

    // Enter selects the skill, removes /compliance token, attaches removable chip, and does not send yet.
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox", { name: labels.skills.pickerLabel })).toBeNull();
    expect(box.value.trim()).toBe("Please run");
    expect(screen.getByRole("region", { name: labels.skills.selectedLabel })).toBeDefined();
    expect(
      screen.getByRole("button", {
        name: labels.skills.remove.replace("{name}", "dept-audit-export"),
      }),
    ).toBeDefined();

    // Sending submits text with structured skillName and clears the chip afterwards.
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith("Please run", {
      skillName: "dept-audit-export",
    });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: labels.skills.selectedLabel })).toBeNull(),
    );

    // Selecting and then removing chip sends without skillName.
    fireEvent.change(box, { target: { value: "/release" } });
    const relList = await screen.findByRole("listbox", { name: labels.skills.pickerLabel });
    fireEvent.click(await within(relList).findByRole("option"));
    fireEvent.click(
      screen.getByRole("button", {
        name: labels.skills.remove.replace("{name}", "release-checklist"),
      }),
    );
    fireEvent.change(box, { target: { value: "Plain follow-up" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenLastCalledWith("Plain follow-up");
  });

  it("sends a pending schedule once on its own Copilot thread after hydration", async () => {
    const adapter = fakeText();
    const launch = {
      threadId: crypto.randomUUID(),
      text: "Schedule my weekly briefing in Asia/Singapore",
    };
    const consumed = vi.fn();
    const submissions: unknown[] = [];
    server.use(
      api.untyped.post(location.origin + "/api/agents/copilot/chat", async ({ request }) => {
        const body = (await request.json()) as {
          threadId: string;
          runId: string;
          messages: { role: "user"; content: string }[];
        };
        submissions.push(body);
        adapter.setResponses([{ text: "Proposed schedule" }]);
        return toServerSentEventsResponse(
          chat({ adapter, threadId: body.threadId, runId: body.runId, messages: body.messages }),
        );
      }),
    );
    renderApp(
      <ScheduleLaunch value={{ request: launch, start: vi.fn(), consumed }}>
        <Copilot onClose={vi.fn()} />
      </ScheduleLaunch>,
      makeAuthz([PERMISSIONS.AGENT_CHAT, PERMISSIONS.AGENT_AUTOMATION_CREATE]),
    );
    await waitFor(() => expect(consumed).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submissions).toHaveLength(1));
    expect(submissions[0]).toMatchObject({
      threadId: launch.threadId,
      forwardedProps: { skillName: "schedule" },
      messages: [{ role: "user", content: launch.text }],
    });
    expect(await screen.findByText("Proposed schedule")).toBeDefined();
  });

  it("shows a friendly empty state when no skills are available and forwards skillName from Copilot", async () => {
    const forwarded: unknown[] = [];
    const adapter = fakeText();
    server.use(
      api.get("/api/agents/{agentId}/skills", ({ response }) => response(200).json([]), {
        once: true,
      }),
      api.untyped.post(`${location.origin}/api/agents/copilot/chat`, async ({ request }) => {
        const body = (await request.json()) as {
          threadId: string;
          runId: string;
          forwardedProps?: unknown;
          messages: { role: "user"; content: string }[];
        };
        forwarded.push(body.forwardedProps);
        adapter.setResponses([{ text: "Skill reply." }]);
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

    const view = renderApp(<Copilot onClose={vi.fn()} />, makeAuthz([PERMISSIONS.AGENT_CHAT]));
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: labels.message });
    fireEvent.change(box, { target: { value: "/" } });
    expect(await screen.findByText(labels.skills.empty)).toBeDefined();
    view.unmount();

    // Now return an authorized skill and verify Copilot forwards skillName on POST /chat.
    server.use(
      api.get("/api/agents/{agentId}/skills", ({ response }) =>
        response(200).json([{ name: "public-checklist", description: "General checklist" }]),
      ),
    );
    renderApp(<Copilot onClose={vi.fn()} />, makeAuthz([PERMISSIONS.AGENT_CHAT]));
    const copilotBox = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: labels.message,
    });
    fireEvent.change(copilotBox, { target: { value: "/public" } });
    const list = await screen.findByRole("listbox", { name: labels.skills.pickerLabel });
    fireEvent.click(await within(list).findByRole("option"));
    fireEvent.change(copilotBox, { target: { value: "Review release notes" } });
    fireEvent.click(screen.getByRole("button", { name: labels.send }));
    expect(await screen.findByText("Skill reply.")).toBeDefined();
    await waitFor(() => expect(forwarded).toHaveLength(1));
    expect(forwarded[0]).toMatchObject({ skillName: "public-checklist" });
  });

  it("shows localized error, preserves draft text, and clears skill chip on plain-text 403 SKILL_UNAVAILABLE", async () => {
    server.use(
      api.get("/api/agents/{agentId}/skills", ({ response }) =>
        response(200).json([{ name: "revoked-skill", description: "Revoked skill" }]),
      ),
      api.untyped.post(`${location.origin}/api/agents/copilot/chat`, () =>
        Response.json({ reasonCode: "SKILL_UNAVAILABLE" }, { status: 403 }),
      ),
    );

    renderApp(<Copilot onClose={vi.fn()} />, makeAuthz([PERMISSIONS.AGENT_CHAT]));
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: labels.message });
    fireEvent.change(box, { target: { value: "/revoked" } });
    const list = await screen.findByRole("listbox", { name: labels.skills.pickerLabel });
    fireEvent.click(await within(list).findByRole("option"));

    fireEvent.change(box, { target: { value: "Keep my draft please" } });
    fireEvent.click(screen.getByRole("button", { name: labels.send }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(labels.skills.unavailable);
    expect(box.value).toBe("Keep my draft please");
    expect(
      screen.queryByRole("button", {
        name: labels.skills.remove.replace("{name}", "revoked-skill"),
      }),
    ).toBeNull();
  });
});

describe("Permission-aware dynamic empty-state suggestions", () => {
  const privilegedPattern =
    /\b(department|departments|role|roles|audit|login|sign-in|scheduled job|job log|notice|announcement|system setting|disabled user|user)\b/i;

  it("shows ONLY generic safe suggestions for a User with only agent:chat in both Copilot and Agent Workspace", async () => {
    const authz = makeAuthz([PERMISSIONS.AGENT_CHAT]);

    const copilotView = renderApp(<Copilot onClose={vi.fn()} />, authz);
    const copilotTitle = await screen.findByText(labels.emptyTitle);
    const copilotEmpty = copilotTitle.closest("[data-slot='empty']") as HTMLElement;
    const copilotButtons = within(copilotEmpty).getAllByRole("button");
    expect(copilotButtons.length).toBeGreaterThanOrEqual(2);
    expect(copilotButtons.length).toBeLessThanOrEqual(4);
    for (const button of copilotButtons) {
      expect(button.textContent).not.toMatch(privilegedPattern);
    }
    copilotView.unmount();

    renderApp(<AgentWorkspace />, authz);
    const workspaceTitle = await screen.findByText(labels.emptyTitle);
    const workspaceEmpty = workspaceTitle.closest("[data-slot='empty']") as HTMLElement;
    const workspaceButtons = within(workspaceEmpty).getAllByRole("button");
    expect(workspaceButtons.length).toBeGreaterThanOrEqual(2);
    expect(workspaceButtons.length).toBeLessThanOrEqual(4);
    for (const button of workspaceButtons) {
      expect(button.textContent).not.toMatch(privilegedPattern);
    }
  });

  it("assembles only authorized tool suggestions for partial permissions and sends on click", async () => {
    const sentMessages: string[] = [];
    const adapter = fakeText();
    server.use(
      api.untyped.post(`${location.origin}/api/agents/copilot/chat`, async ({ request }) => {
        const body = (await request.json()) as {
          threadId: string;
          runId: string;
          messages: { role: "user"; content: string }[];
        };
        sentMessages.push(body.messages.at(-1)?.content ?? "");
        adapter.setResponses([{ text: "Here are the login logs." }]);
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

    renderApp(
      <AgentWorkspace />,
      makeAuthz([PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_DEPT_LIST, PERMISSIONS.LOG_LOGIN_LIST]),
    );

    const empty = (await screen.findByText(labels.emptyTitle)).closest(
      "[data-slot='empty']",
    ) as HTMLElement;
    const buttons = within(empty).getAllByRole("button");
    expect(buttons).toHaveLength(2);
    const texts = buttons.map((button) => button.textContent);
    expect(texts).toEqual([labels.suggestions.departments, labels.suggestions.loginLogs]);

    // Clicking a suggestion sends it cleanly.
    fireEvent.click(buttons[1]!);
    expect(await screen.findByText("Here are the login logs.")).toBeDefined();
    expect(sentMessages).toEqual([labels.suggestions.loginLogs]);
  });

  it("caps super admin suggestions to 4 diverse built-in tool prompts", async () => {
    renderApp(<Copilot onClose={vi.fn()} />, makeAuthz([], { isSuperAdmin: true }));
    const empty = (await screen.findByText(labels.emptyTitle)).closest(
      "[data-slot='empty']",
    ) as HTMLElement;
    const buttons = within(empty).getAllByRole("button");
    expect(buttons).toHaveLength(4);
    expect(buttons.map((b) => b.textContent)).toEqual([
      labels.suggestions.departments,
      labels.suggestions.auditLogs,
      labels.suggestions.roles,
      labels.suggestions.scheduledJobs,
    ]);
  });

  it("disables empty-state suggestion buttons while voice dictation is recording", async () => {
    server.use(agentCapabilities({ transcriptionEnabled: true }));
    const stopTrack = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: stopTrack }],
        })),
      },
    });
    class StubMediaRecorder {
      state: "inactive" | "recording" = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      static isTypeSupported() {
        return true;
      }
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", StubMediaRecorder);

    renderApp(<AgentWorkspace />, makeAuthz([PERMISSIONS.AGENT_CHAT]));
    const empty = (await screen.findByText(labels.emptyTitle)).closest(
      "[data-slot='empty']",
    ) as HTMLElement;
    const suggestionButtons = within(empty).getAllByRole("button");
    expect(suggestionButtons.every((button) => !button.hasAttribute("disabled"))).toBe(true);

    const micButton = await screen.findByRole("button", { name: labels.voice.start });
    fireEvent.click(micButton);
    await screen.findByRole("button", { name: labels.voice.stopAndTranscribe });

    await waitFor(() => {
      expect(
        within(empty)
          .getAllByRole("button")
          .every((button) => button.hasAttribute("disabled")),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: labels.voice.cancel }));
    await waitFor(() => {
      expect(
        within(empty)
          .getAllByRole("button")
          .every((button) => !button.hasAttribute("disabled")),
      ).toBe(true);
    });
  });
});
