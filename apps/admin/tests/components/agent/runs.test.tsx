// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentRunDetail, AgentRunItem } from "@/components/agent/run-detail-sheet";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/authz";
import {
  AgentRunsConsole,
  type AgentRunsSearch,
  agentRunsTableSearch,
} from "@/routes/_dashboard/agent/runs";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@tanstack/react-router");
  return {
    ...actual,
    Link: ({
      children,
      to,
      search,
      className,
    }: {
      children: ReactNode;
      to: string;
      search?: Record<string, string>;
      className?: string;
    }) => {
      const qs = search ? `?${new URLSearchParams(search).toString()}` : "";
      return (
        <a className={className} href={`${to}${qs}`}>
          {children}
        </a>
      );
    },
  };
});

const labels = en.agent.runs;

function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["ops_reviewer"],
    permissions: [PERMISSIONS.AGENT_RUN_LIST, PERMISSIONS.LOG_AUDIT_LIST],
    dataScopes: [],
    ...overrides,
  };
}

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  unbind();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ConsoleHarness({ authz = makeAuthz() }: { authz?: AuthzMe }) {
  const [search, setSearch] = useState<AgentRunsSearch>(() =>
    agentRunsTableSearch.validateSearch({}),
  );
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AuthzProvider initialAuthz={authz}>
          <AgentRunsConsole
            onNavigate={(update) => setSearch((prev) => update(prev))}
            rawSearch={search}
          />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>
  );
}

const SAMPLE_RUN_ITEM: AgentRunItem = {
  runId: "run_01",
  parentRunId: null,
  threadId: "thread_01",
  threadTitle: "Department cleanup review",
  agentId: "copilot",
  status: "completed",
  userId: "user_alice",
  userName: "Alice Chen",
  username: "alice",
  userArchived: false,
  deptId: 10,
  deptName: "Operations",
  startedAt: "2026-12-18T08:00:00.000Z",
  finishedAt: "2026-12-18T08:00:02.450Z",
  durationMs: 2450,
  traceId: "trace-abc-123",
  interruptCount: 1,
  pendingInterruptCount: 0,
  approvedInterruptCount: 1,
  rejectedInterruptCount: 0,
  cancelledInterruptCount: 0,
};

const SAMPLE_RUN_DETAIL: AgentRunDetail = {
  ...SAMPLE_RUN_ITEM,
  model: {
    modelId: "hit-id",
    modelName: "Claude",
    connectionId: "conn-id",
    api: "anthropic",
    fallbacks: [{ modelId: "primary-id", reason: "rateLimit" }],
  },
  traceUrl: "https://phoenix.example.test/traces/trace-abc-123",
  delegations: [
    {
      slug: "review",
      name: "Specialist",
      depth: 2,
      parentSlug: "research",
      status: "blocked",
      durationMs: 120,
      reason: "DELEGATION_DEPTH_EXCEEDED",
    },
  ],
  interrupts: [
    {
      interruptId: "int_01",
      runId: "run_01",
      kind: "tool-approval",
      toolCallId: "tc_01",
      toolName: "updateUserStatus",
      status: "resolved",
      originalArgs: { userId: "u_9", status: "disabled", reason: "Initial check" },
      editedArgs: { userId: "u_9", status: "disabled", reason: "Verified inactive" },
      decision: "approved",
      decisionReason: "Confirmed with department manager",
      approverId: "user_lead",
      approverName: "Bob Lin",
      approverUsername: "bob",
      approverArchived: false,
      requestedAt: "2026-12-18T08:00:01.000Z",
      decidedAt: "2026-12-18T08:00:02.000Z",
      resolvedAt: "2026-12-18T08:00:02.100Z",
    },
  ],
};

describe("Agent Runs & Approvals Console (/agent/runs)", () => {
  it("lists runs with status, actor, department, interrupt summary, and opens detail sheet with diff, trace link, and audit link", async () => {
    const requestedQueries: string[] = [];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    server.use(
      api.get("/api/agents/runs", ({ request, response }) => {
        requestedQueries.push(new URL(request.url).search);
        return response(200).json({
          items: [SAMPLE_RUN_ITEM],
          total: 1,
          page: 1,
          pageSize: 20,
        });
      }),
      api.get("/api/agents/runs/{runId}", ({ response }) => response(200).json(SAMPLE_RUN_DETAIL)),
    );

    render(<ConsoleHarness />);

    expect(await screen.findByText("Department cleanup review")).toBeDefined();
    expect(screen.getByText("Alice Chen")).toBeDefined();
    expect(screen.getByText("Operations")).toBeDefined();
    expect(screen.getByText("1 interrupt")).toBeDefined();
    expect(screen.getByText("1 approved")).toBeDefined();

    // Open detail sheet by clicking the thread title.
    fireEvent.click(screen.getByRole("button", { name: "Department cleanup review" }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("trace-abc-123")).toBeDefined();

    for (const text of [
      "Specialist",
      "review",
      "Blocked",
      "120 ms",
      en.agent.delegation.DELEGATION_DEPTH_EXCEEDED,
      "hit-id",
      "Claude",
      "conn-id",
      "Anthropic Messages",
      "primary-id",
      "Rate limited",
    ]) {
      expect(within(dialog).getByText(text)).toBeDefined();
    }

    // Copy traceId button works.
    fireEvent.click(within(dialog).getByRole("button", { name: labels.copyTraceId }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("trace-abc-123");
    });

    // External Phoenix link is rendered.
    const phoenixLink = within(dialog).getByRole("link", { name: labels.openPhoenixTrace });
    expect(phoenixLink.getAttribute("href")).toBe(
      "https://phoenix.example.test/traces/trace-abc-123",
    );

    // Argument diff shows edited field difference and approver metadata.
    expect(within(dialog).getByText("updateUserStatus")).toBeDefined();
    expect(within(dialog).getByText("Bob Lin")).toBeDefined();
    expect(within(dialog).getByText("Confirmed with department manager")).toBeDefined();
    expect(within(dialog).getByText(labels.argsDiffTitle)).toBeDefined();
    expect(within(dialog).getByText(/Initial check/)).toBeDefined();
    expect(within(dialog).getByText(/Verified inactive/)).toBeDefined();

    // Audit Log deep link is shown when user holds log:audit:list.
    const auditLink = within(dialog).getByRole("link", { name: labels.viewAuditLog });
    expect(auditLink.getAttribute("href")).toBe("/logs/audit?actorType=agent&interruptId=int_01");
    expect(requestedQueries.length).toBeGreaterThan(0);
  });

  it("hides the Audit Log deep link when the operator lacks log:audit:list", async () => {
    server.use(
      api.get("/api/agents/runs", ({ response }) =>
        response(200).json({
          items: [SAMPLE_RUN_ITEM],
          total: 1,
          page: 1,
          pageSize: 20,
        }),
      ),
      api.get("/api/agents/runs/{runId}", ({ response }) =>
        response(200).json({ ...SAMPLE_RUN_DETAIL, traceUrl: null }),
      ),
    );

    render(
      <ConsoleHarness
        authz={makeAuthz({
          permissions: [PERMISSIONS.AGENT_RUN_LIST],
        })}
      />,
    );

    expect(await screen.findByText("Department cleanup review")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Department cleanup review" }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("updateUserStatus")).toBeDefined();
    expect(within(dialog).queryByRole("link", { name: labels.viewAuditLog })).toBeNull();
    expect(within(dialog).queryByRole("link", { name: labels.openPhoenixTrace })).toBeNull();
  });

  it("opens the Run detail Sheet when clicking a non-interactive table row cell", async () => {
    server.use(
      api.get("/api/agents/runs", ({ response }) =>
        response(200).json({
          items: [SAMPLE_RUN_ITEM],
          total: 1,
          page: 1,
          pageSize: 20,
        }),
      ),
      api.get("/api/agents/runs/{runId}", ({ response }) => response(200).json(SAMPLE_RUN_DETAIL)),
    );

    render(<ConsoleHarness />);

    const actorCell = await screen.findByText("Alice Chen");
    fireEvent.click(actorCell);

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("trace-abc-123")).toBeDefined();
  });
});
