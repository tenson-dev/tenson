// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ReactRouter from "@tanstack/react-router";
import { chat, fakeText, toServerSentEventsResponse } from "@tenson/agent/testing";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Copilot from "@/components/agent/copilot";
import {
  buildModelOverrideProps,
  DEFAULT_MODEL_OVERRIDE,
  type AgentCapabilities,
} from "@/components/agent/model-override";
import { AgentPageContextProvider } from "@/components/agent/page-context";
import { AgentWorkspace } from "@/components/agent/workspace";
import en from "@/i18n/messages/en-US";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/color-scheme";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { agentAttachmentCapabilities, agentCapabilities, api, server } = await vi.hoisted(
  () => import("../../support/api-server"),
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
vi.mock("@/lib/authz", () => ({
  useAuthz: () => ({ userId: "user-1", isSuperAdmin: true, permissions: [] }),
  useHasPermission: () => true,
}));
vi.mock("@/i18n/preferences-provider", () => ({
  useAdminPreferences: () => ({ locale: "en-US", pending: false }),
}));

const copilotLabels = en.shell.copilot;
const overrideLabels = en.shell.copilot.modelOverride;
const effortLabels = en.agent.models.debug;

const DEFAULT_MODEL_ID = "11111111-1111-4111-8111-111111111111";
const REASONING_MODEL_ID = "22222222-2222-4222-8222-222222222222";
const TOOL_REQUIRED_MODEL_ID = "33333333-3333-4333-8333-333333333333";
const PLAIN_MODEL_ID = "44444444-4444-4444-8444-444444444444";

const richCapabilities: AgentCapabilities = {
  chatReady: true,
  allowSessionModelOverride: true,
  defaultChat: {
    modelId: DEFAULT_MODEL_ID,
    api: "chat-completions",
    reasoningEffort: null,
  },
  models: [
    {
      id: DEFAULT_MODEL_ID,
      name: "gpt-oss:20b",
      displayName: "Default Fast",
      supportsVision: false,
      reasoningEfforts: {
        responses: ["low", "medium", "high"],
        "chat-completions": ["low", "medium", "high"],
      },
    },
    {
      id: REASONING_MODEL_ID,
      name: "qwen3.8:27b",
      displayName: "Qwen Reasoning",
      supportsVision: false,
      reasoningEfforts: {
        responses: ["none", "low", "medium"],
        "chat-completions": ["none", "low", "medium", "xhigh"],
      },
    },
    {
      id: TOOL_REQUIRED_MODEL_ID,
      name: "gpt-6-luna",
      displayName: "Tool Required",
      supportsVision: true,
      reasoningEfforts: {
        responses: ["none", "low", "medium", "high"],
        "chat-completions": ["none", "low", "medium", "high"],
        chatCompletionsWithTools: ["none"],
      },
    },
    {
      id: PLAIN_MODEL_ID,
      name: "plain-chat",
      displayName: "Plain Chat",
      supportsVision: false,
    },
  ],
  memoryEnabled: false,
  transcriptionEnabled: false,
};

let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  server.use(
    agentAttachmentCapabilities(),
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

function renderWithProviders(node: ReactNode) {
  return render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AdminColorSchemeContext value={createAdminColorScheme("light")}>
          <AgentPageContextProvider>{node}</AgentPageContextProvider>
        </AdminColorSchemeContext>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

describe("Session model and reasoning effort override", () => {
  it("hides the override bar when policy is disabled or only one plain model exists", async () => {
    server.use(
      agentCapabilities({
        ...richCapabilities,
        allowSessionModelOverride: false,
      }),
    );

    const view = renderWithProviders(<Copilot onClose={vi.fn()} />);
    await screen.findByRole("textbox", { name: copilotLabels.message });
    await waitFor(() =>
      expect(
        client.getQueryState([
          "get",
          "/api/agents/{agentId}/capabilities",
          { params: { path: { agentId: "copilot" } } },
        ])?.status,
      ).toBe("success"),
    );
    expect(screen.queryByRole("group", { name: overrideLabels.label })).toBeNull();
    view.unmount();

    client.clear();
    server.use(
      agentCapabilities({
        chatReady: true,
        allowSessionModelOverride: true,
        defaultChat: {
          modelId: PLAIN_MODEL_ID,
          api: "chat-completions",
          reasoningEffort: null,
        },
        models: [
          {
            id: PLAIN_MODEL_ID,
            name: "plain-chat",
            displayName: "Plain Chat",
            supportsVision: false,
          },
        ],
        memoryEnabled: false,
        transcriptionEnabled: false,
      }),
    );
    renderWithProviders(<AgentWorkspace />);
    await screen.findByRole("textbox", { name: copilotLabels.message });
    await waitFor(() =>
      expect(
        client.getQueryState([
          "get",
          "/api/agents/{agentId}/capabilities",
          { params: { path: { agentId: "copilot" } } },
        ])?.status,
      ).toBe("success"),
    );
    expect(screen.queryByRole("group", { name: overrideLabels.label })).toBeNull();
  });

  it("updates reasoning effort options when switching models and sends override props only when overriding default", async () => {
    const user = userEvent.setup();
    const forwarded: unknown[] = [];
    const adapter = fakeText();
    server.use(
      agentCapabilities(richCapabilities),
      api.untyped.post(`${location.origin}/api/agents/copilot/chat`, async ({ request }) => {
        const body = (await request.json()) as {
          threadId: string;
          runId: string;
          forwardedProps?: unknown;
          messages: { role: "user"; content: string }[];
        };
        forwarded.push(body.forwardedProps);
        adapter.setResponses([{ text: "Okay." }]);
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

    renderWithProviders(<Copilot onClose={vi.fn()} />);

    const group = await screen.findByRole("group", { name: overrideLabels.label });
    const modelTrigger = within(group).getByRole("combobox", { name: overrideLabels.model });
    const effortTrigger = within(group).getByRole("combobox", {
      name: overrideLabels.reasoningEffort,
    });
    const textbox = await screen.findByRole("textbox", { name: copilotLabels.message });

    // 1. Default model + default effort sends no override props.
    fireEvent.change(textbox, { target: { value: "Default turn" } });
    fireEvent.click(screen.getByRole("button", { name: copilotLabels.send }));
    await waitFor(() => expect(forwarded).toHaveLength(1));
    expect(forwarded[0]).toEqual({});
    await waitFor(() =>
      expect(screen.getByRole("button", { name: copilotLabels.send })).toBeDefined(),
    );

    // 2. Select Qwen Reasoning -> effort list refreshes to include "xhigh"; choose "xhigh".
    await user.click(modelTrigger);
    await user.click(await screen.findByRole("option", { name: "Qwen Reasoning" }));

    await user.click(effortTrigger);
    expect(await screen.findByRole("option", { name: effortLabels.xhigh })).toBeDefined();
    await user.click(await screen.findByRole("option", { name: effortLabels.xhigh }));

    fireEvent.change(textbox, { target: { value: "Reasoning turn" } });
    fireEvent.click(screen.getByRole("button", { name: copilotLabels.send }));
    await waitFor(() => expect(forwarded).toHaveLength(2));
    expect(forwarded[1]).toEqual({
      modelId: REASONING_MODEL_ID,
      reasoningEffort: "xhigh",
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: copilotLabels.send })).toBeDefined(),
    );

    // 3. Switch to Tool Required (chatCompletionsWithTools: ["none"]) -> resets incompatible
    //    "xhigh" to required "none" and exposes only "none" in the effort selector.
    await user.click(modelTrigger);
    await user.click(await screen.findByRole("option", { name: "Tool Required" }));

    await user.click(effortTrigger);
    expect(screen.queryByRole("option", { name: effortLabels.xhigh })).toBeNull();
    expect(screen.queryByRole("option", { name: effortLabels.default })).toBeNull();
    expect(await screen.findByRole("option", { name: effortLabels.none })).toBeDefined();
    await user.keyboard("{Escape}");

    fireEvent.change(textbox, { target: { value: "Tool constrained turn" } });
    fireEvent.click(screen.getByRole("button", { name: copilotLabels.send }));
    await waitFor(() => expect(forwarded).toHaveLength(3));
    expect(forwarded[2]).toEqual({
      modelId: TOOL_REQUIRED_MODEL_ID,
      reasoningEffort: "none",
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: copilotLabels.send })).toBeDefined(),
    );

    // 4. Switch to Plain Chat (no reasoning efforts) -> effort selector disappears and only modelId is sent.
    await user.click(modelTrigger);
    await user.click(await screen.findByRole("option", { name: "Plain Chat" }));
    expect(
      within(group).queryByRole("combobox", { name: overrideLabels.reasoningEffort }),
    ).toBeNull();

    fireEvent.change(textbox, { target: { value: "Plain turn" } });
    fireEvent.click(screen.getByRole("button", { name: copilotLabels.send }));
    await waitFor(() => expect(forwarded).toHaveLength(4));
    expect(forwarded[3]).toEqual({
      modelId: PLAIN_MODEL_ID,
    });
  });

  it("renders override controls in Agent Workspace and sends only reasoningEffort when overriding default model effort", async () => {
    const user = userEvent.setup();
    const forwarded: unknown[] = [];
    const adapter = fakeText();
    server.use(
      agentCapabilities(richCapabilities),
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

    renderWithProviders(<AgentWorkspace />);

    const group = await screen.findByRole("group", { name: overrideLabels.label });
    const effortTrigger = within(group).getByRole("combobox", {
      name: overrideLabels.reasoningEffort,
    });
    await user.click(effortTrigger);
    await user.click(await screen.findByRole("option", { name: effortLabels.high }));

    const textbox = await screen.findByRole("textbox", { name: copilotLabels.message });
    fireEvent.change(textbox, { target: { value: "Deep check" } });
    fireEvent.click(screen.getByRole("button", { name: copilotLabels.send }));

    await waitFor(() => expect(forwarded).toHaveLength(1));
    expect(forwarded[0]).toEqual({
      reasoningEffort: "high",
    });
  });

  it("omits stale or matching-default overrides in buildModelOverrideProps", () => {
    expect(buildModelOverrideProps(DEFAULT_MODEL_OVERRIDE, richCapabilities)).toEqual({});
    expect(
      buildModelOverrideProps(
        { modelId: "99999999-9999-4999-8999-999999999999", reasoningEffort: "xhigh" },
        richCapabilities,
      ),
    ).toEqual({});
    expect(
      buildModelOverrideProps(
        { modelId: REASONING_MODEL_ID, reasoningEffort: "high" },
        richCapabilities,
      ),
    ).toEqual({ modelId: REASONING_MODEL_ID });
    expect(
      buildModelOverrideProps(
        { modelId: TOOL_REQUIRED_MODEL_ID, reasoningEffort: "default" },
        richCapabilities,
      ),
    ).toEqual({ modelId: TOOL_REQUIRED_MODEL_ID, reasoningEffort: "none" });
    expect(
      buildModelOverrideProps(
        { modelId: "default", reasoningEffort: "none" },
        {
          ...richCapabilities,
          defaultChat: {
            modelId: TOOL_REQUIRED_MODEL_ID,
            api: "chat-completions",
            reasoningEffort: "none",
          },
        },
      ),
    ).toEqual({});
    expect(
      buildModelOverrideProps(
        { modelId: REASONING_MODEL_ID, reasoningEffort: "xhigh" },
        { ...richCapabilities, allowSessionModelOverride: false },
      ),
    ).toEqual({});
  });

  it("shows localized error and preserves draft text and skill chip on plain-text 403 MODEL_OVERRIDE_DISABLED", async () => {
    const user = userEvent.setup();
    server.use(
      agentCapabilities(richCapabilities),
      api.get("/api/agents/{agentId}/skills", ({ response }) =>
        response(200).json([{ name: "ops-checklist", description: "Ops checklist" }]),
      ),
      api.untyped.post(`${location.origin}/api/agents/copilot/chat`, () =>
        Response.json({ reasonCode: "MODEL_OVERRIDE_DISABLED" }, { status: 403 }),
      ),
    );

    renderWithProviders(<Copilot onClose={vi.fn()} />);
    const group = await screen.findByRole("group", { name: overrideLabels.label });
    const modelTrigger = within(group).getByRole("combobox", { name: overrideLabels.model });
    await user.click(modelTrigger);
    await user.click(await screen.findByRole("option", { name: "Plain Chat" }));

    const textbox = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: copilotLabels.message,
    });
    fireEvent.change(textbox, { target: { value: "/ops" } });
    const list = await screen.findByRole("listbox", { name: copilotLabels.skills.pickerLabel });
    fireEvent.click(await within(list).findByRole("option"));

    fireEvent.change(textbox, { target: { value: "Keep this question" } });
    fireEvent.click(screen.getByRole("button", { name: copilotLabels.send }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(overrideLabels.disabled);
    expect(textbox.value).toBe("Keep this question");
    // Skill chip is preserved when rejection is MODEL_OVERRIDE_DISABLED (not SKILL_UNAVAILABLE).
    expect(
      screen.getByRole("button", {
        name: copilotLabels.skills.remove.replace("{name}", "ops-checklist"),
      }),
    ).toBeDefined();
  });
});
