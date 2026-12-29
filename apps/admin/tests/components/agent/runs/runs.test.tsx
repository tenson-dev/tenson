// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Dataset } from "@/components/agent/evaluations/evaluation-forms";
import { type AgentRunsSearch, agentRunsTableSearch } from "@/components/agent/runs/run-search";
import en from "@/i18n/messages/en-US";
import * as transfer from "@/lib/api/file-transfer";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";
import { AgentRunsConsole } from "@/routes/_dashboard/agent/runs";

import {
  agent as uiAgent,
  confirmAgentAction,
  performAgentAction,
} from "../../../support/agent-confirmation";
import { bindTestRegionalPreferences } from "../../../support/regional-preferences";
import { SAMPLE_RUN_ITEM, SAMPLE_RUN_DETAIL } from "./run-fixtures";

const { api, server, calls, requestPaths } = await vi.hoisted(
  () => import("../../../support/api-server"),
);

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
    permissions: [
      PERMISSIONS.AGENT_AUTOMATION_LIST,
      PERMISSIONS.AGENT_RUN_LIST,
      PERMISSIONS.LOG_AUDIT_LIST,
    ],
    dataScopes: [],
    ...overrides,
  };
}

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
  server.use(
    api.get("/api/agents/approvals", ({ response }) =>
      response(200).json({ items: [], total: 0, page: 1, pageSize: 20 }),
    ),
  );
});

afterEach(() => {
  cleanup();
  unbind();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ConsoleHarness({
  authz = makeAuthz(),
  impersonated,
}: {
  authz?: AuthzMe;
  impersonated?: boolean;
}) {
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
            impersonated={impersonated}
            onNavigate={(update) => setSearch((prev) => update(prev))}
            rawSearch={search}
          />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>
  );
}

describe("Agent Runs & Approvals Console (/agent/runs)", () => {
  it("lists runs with status, actor, department, interrupt summary, and opens detail sheet with diff, trace link, and audit link", async () => {
    const requestedQueries: string[] = [];
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    server.use(
      api.get("/api/agent/runs", ({ request, response }) => {
        requestedQueries.push(new URL(request.url).search);
        return response(200).json({
          items: [SAMPLE_RUN_ITEM],
          total: 1,
          page: 1,
          pageSize: 20,
        });
      }),
      api.get("/api/agent/runs/{runId}", ({ response }) => response(200).json(SAMPLE_RUN_DETAIL)),
    );

    render(<ConsoleHarness />);

    expect(await screen.findByText(SAMPLE_RUN_ITEM.threadId)).toBeDefined();
    expect(screen.getByText("Alice Chen")).toBeDefined();
    expect(screen.getByText("Operations")).toBeDefined();
    expect(screen.getByText("1 interrupt")).toBeDefined();
    expect(screen.getByText("1 approved")).toBeDefined();

    const thread = "Open run thread_01 (#run_01)";
    const names = uiAgent
      .snapshot()
      .filter((entry) => !entry.offPage)
      .map((entry) => entry.label);
    expect(names).toEqual(expect.arrayContaining([thread, "View details run_01"]));
    expect(screen.getByRole("button", { name: thread }).textContent).toBe(SAMPLE_RUN_ITEM.threadId);
    await performAgentAction({ ref: thread, action: "press" });

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("trace-abc-123")).toBeDefined();
    expect(within(dialog).getByText("Python")).toBeTruthy();
    expect(within(dialog).getByText("weekly-report")).toBeTruthy();
    expect(within(dialog).getByText("scripts/weekly.py")).toBeTruthy();
    expect(within(dialog).getByText(/Exit code 0/)).toBeTruthy();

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

    expect(within(dialog).queryByRole("link", { name: "Daily report" })).toBeNull();
    expect(within(dialog).getByText("Daily report")).toBeDefined();
    expect(within(dialog).queryByText(en.agent.automations.history)).toBeNull();
    expect(within(dialog).getByText("Notice · Sent")).toBeDefined();
    // Audit Log deep link is shown when user holds log:audit:list.
    const auditLink = within(dialog).getByRole("link", { name: labels.viewAuditLog });
    expect(auditLink.getAttribute("href")).toBe("/logs/audit?actorType=agent&interruptId=int_01");
    expect(requestedQueries.length).toBeGreaterThan(0);
  });

  it("localizes interrupt kinds and shows the model only once when its name matches its ID", async () => {
    const detail = {
      ...SAMPLE_RUN_DETAIL,
      model: { ...SAMPLE_RUN_DETAIL.model!, modelName: "hit-id" },
      interrupts: ["tool_approval", "form", "other_kind"].map((kind) => ({
        ...SAMPLE_RUN_DETAIL.interrupts[0]!,
        interruptId: kind + "_id",
        kind,
      })),
    };
    server.use(
      api.get("/api/agent/runs", ({ response }) =>
        response(200).json({ items: [SAMPLE_RUN_ITEM], total: 1, page: 1, pageSize: 20 }),
      ),
      api.get("/api/agent/runs/{runId}", ({ response }) => response(200).json(detail)),
    );

    render(<ConsoleHarness />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: `Open run ${SAMPLE_RUN_ITEM.threadId} (#${SAMPLE_RUN_ITEM.runId})`,
      }),
    );
    const sheet = within(await screen.findByRole("dialog"));
    await sheet.findByText("other_kind");
    expect(sheet.getByText(labels.interruptKindToolApproval)).toBeTruthy();
    expect(sheet.getByText(labels.interruptKindGeneric)).toBeTruthy();
    expect(sheet.getAllByText("hit-id")).toHaveLength(1);
  });

  it("hides the Audit Log deep link when the operator lacks log:audit:list", async () => {
    server.use(
      api.get("/api/agent/runs", ({ response }) =>
        response(200).json({
          items: [SAMPLE_RUN_ITEM],
          total: 1,
          page: 1,
          pageSize: 20,
        }),
      ),
      api.get("/api/agent/runs/{runId}", ({ response }) =>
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

    expect(await screen.findByText(SAMPLE_RUN_ITEM.threadId)).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", {
        name: `Open run ${SAMPLE_RUN_ITEM.threadId} (#${SAMPLE_RUN_ITEM.runId})`,
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("updateUserStatus")).toBeDefined();
    expect(within(dialog).queryByRole("link", { name: labels.viewAuditLog })).toBeNull();
    expect(within(dialog).queryByRole("link", { name: labels.openPhoenixTrace })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Export/ })).toBeNull();
  });

  it("opens the Run detail Sheet when clicking a non-interactive table row cell", async () => {
    server.use(
      api.get("/api/agent/runs", ({ response }) =>
        response(200).json({
          items: [SAMPLE_RUN_ITEM],
          total: 1,
          page: 1,
          pageSize: 20,
        }),
      ),
      api.get("/api/agent/runs/{runId}", ({ response }) => response(200).json(SAMPLE_RUN_DETAIL)),
    );

    render(<ConsoleHarness />);

    const actorCell = await screen.findByText("Alice Chen");
    fireEvent.click(actorCell);

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("trace-abc-123")).toBeDefined();
  });
});

const evaluationLabels = en.agent.evaluations;
const emptyRuns = api.get("/api/agent/runs", ({ response }) =>
  response(200).json({ items: [], total: 0, page: 1, pageSize: 20 }),
);
it("renders scoped quality trends and opens the Agent Run drawer from negative feedback", async () => {
  const metrics = { approvalRate: 0.75, rulePassRate: 1, avgJudgeScore: 0.8 };
  const group = { ...metrics, totalCount: 6 };
  server.use(
    emptyRuns,
    api.get("/api/agents/evaluations/overview", ({ response }) =>
      response(200).json({
        summary: { ...metrics, feedbackCount: 4, ruleCount: 1, judgeCount: 1 },
        trend: [{ ...group, date: "2026-12-18" }],
        byAgent: [{ ...group, agentId: "copilot" }],
        byVersion: [
          { ...group, agentId: "copilot", definitionVersionNumber: 3, totalCount: 4 },
          { ...group, agentId: "copilot", definitionVersionNumber: 2, totalCount: 2 },
        ],
        byModel: [{ ...group, modelId: "m1", modelName: "Example model" }],
      }),
    ),
    api.get("/api/agents/evaluations/low-scores", ({ response }) =>
      response(200).json({
        page: 1,
        pageSize: 20,
        total: 1,
        items: [
          {
            id: "low",
            definitionVersionNumber: 3,
            agentId: "copilot",
            runId: "run_01",
            source: "feedback",
            name: "feedback",
            modelId: "m1",
            modelName: "Example model",
            score: 0,
            comment: "Wrong date",
            tags: ["incorrect"],
            userName: "Alice",
            deptName: "Operations",
            createdAt: SAMPLE_RUN_ITEM.startedAt,
          },
        ],
      }),
    ),
    api.get("/api/agent/runs/{runId}", ({ params, response }) => {
      expect(params.runId).toBe("run_01");
      return response(200).json(SAMPLE_RUN_DETAIL);
    }),
  );
  render(<ConsoleHarness />);
  expect(screen.queryByRole("tab", { name: evaluationLabels.datasets })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: evaluationLabels.quality }));
  expect(await screen.findByText("2026-12-18")).toBeDefined();
  expect(screen.getAllByText("75%")).toHaveLength(2);
  expect(await screen.findByText("v3")).toBeDefined();
  fireEvent.click(screen.getByRole("tab", { name: evaluationLabels.byVersion }));
  expect(await screen.findByText("v2")).toBeDefined();
  expect(screen.getByRole("columnheader", { name: /Agent & Version/ })).toBeTruthy();
  expect(screen.getAllByText("v3")).toHaveLength(2);
  fireEvent.click(screen.getByRole("tab", { name: evaluationLabels.byModel }));
  await waitFor(() => expect(screen.getAllByText("Example model").length).toBeGreaterThan(1));
  fireEvent.click(await screen.findByText(/Wrong date/));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("trace-abc-123")).toBeDefined();
});

it("creates and edits an Evaluation Dataset, runs a candidate, compares results and confirms deletion", async () => {
  const t = evaluationLabels;
  const common = en.system.common;
  const createdAt = SAMPLE_RUN_ITEM.startedAt;
  let rows: Dataset[] = [];
  const base = {
    id: "base",
    isDraft: false,
    definitionVersionNumber: 2,
    baseVersionNumber: null,
    datasetId: "ds",
    agentSlug: "copilot",
    modelId: null,
    modelName: "Original",
    status: "completed" as const,
    createdAt,
    startedAt: createdAt,
    finishedAt: createdAt,
    totalCases: 1,
    completedCases: 1,
    passedCases: 0,
    passRate: 0,
    avgRuleScore: 0,
    avgJudgeScore: null,
    errorMessage: null,
  };
  const target = {
    ...base,
    id: "target",
    isDraft: true,
    definitionVersionNumber: null,
    baseVersionNumber: 3,
    modelId: "new",
    modelName: "Candidate",
    createdAt: SAMPLE_RUN_ITEM.finishedAt!,
    passedCases: 1,
    passRate: 1,
    avgRuleScore: 1,
  };
  const item = {
    id: "item",
    caseId: "capital",
    caseName: "Capital",
    prompt: "Capital?",
    actualOutput: "Berlin",
    rulePassed: false,
    ruleScore: 0,
    judgeScore: null,
    judgeReason: null,
    latencyMs: 5,
    status: "completed" as const,
    errorMessage: null,
    createdAt,
  };
  const batches: (typeof base | typeof target)[] = [];
  server.use(
    emptyRuns,
    api.get("/api/agents/evaluations/datasets", ({ response }) =>
      response(200).json({
        items: rows,
        agents: [
          {
            slug: "copilot",
            name: "Copilot",
            versionNumbers: [3, 2, 1],
            publishedVersionNumber: 3,
            hasDraft: true,
          },
          {
            slug: "new-agent",
            name: "New agent",
            versionNumbers: [],
            publishedVersionNumber: null,
            hasDraft: true,
          },
        ],
        models: [{ id: "new", displayName: "Candidate" }],
      }),
    ),
    api.post("/api/agents/evaluations/datasets", async ({ request, response }) => {
      const row = {
        description: "",
        agentSlug: null,
        ...(await request.json()),
        id: "ds",
        createdAt,
        updatedAt: createdAt,
      };
      rows = [row];
      return response(201).json(row);
    }),
    api.put("/api/agents/evaluations/datasets/{id}", async ({ request, response }) => {
      const row = { ...rows[0]!, ...(await request.json()) };
      rows = [row];
      return response(200).json(row);
    }),
    api.delete("/api/agents/evaluations/datasets/{id}", ({ response }) => {
      rows = [];
      return response(200).json({ deleted: true });
    }),
    api.get("/api/agents/evaluations/datasets/{id}/runs", ({ response }) =>
      response(200).json([...batches]),
    ),
    api.post("/api/agents/evaluations/datasets/{id}/runs", async ({ request, response }) => {
      const first = batches.length === 0;
      expect(await request.json()).toEqual(
        first
          ? { agentSlug: "copilot", versionNumber: 2, modelId: null }
          : { agentSlug: "copilot", modelId: "new", target: "draft" },
      );
      const batch = first ? base : target;
      batches.push(batch);
      return response(202).json(batch);
    }),
    api.get("/api/agents/evaluations/runs/compare", ({ request, response }) => {
      const params = new URL(request.url).searchParams;
      expect(params.get("baseRunId")).toBe("base");
      expect(params.get("targetRunId")).toBe("target");
      return response(200).json({
        base,
        target,
        deltas: { passRate: 1, avgRuleScore: 1, avgJudgeScore: null },
        items: [
          {
            caseId: "capital",
            base: item,
            target: { ...item, actualOutput: "Paris", ruleScore: 1, rulePassed: true },
            ruleDelta: 1,
            judgeDelta: null,
          },
        ],
      });
    }),
    api.get("/api/agents/evaluations/runs/{runId}", ({ params, response }) => {
      expect(params.runId).toBe("base");
      return response(200).json({ ...base, items: [item] });
    }),
  );
  render(<ConsoleHarness authz={makeAuthz({ isSuperAdmin: true })} />);
  fireEvent.click(screen.getByRole("tab", { name: t.datasets }));
  const create = await screen.findByRole("button", { name: t.create });
  await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
  fireEvent.click(create);
  const sheet = within(await screen.findByRole("dialog"));
  for (const [name, value] of [
    [/Dataset name/, "Cities"],
    [/Case name/, "Capital"],
    [/Test prompt/, "Capital?"],
    [/Required keywords/, "Paris\nFrance"],
  ] as const)
    fireEvent.input(sheet.getByLabelText(name), { target: { value } });
  fireEvent.click(sheet.getByRole("combobox", { name: t.defaultAgent }));
  fireEvent.click(await screen.findByRole("option", { name: "Copilot" }));
  fireEvent.click(sheet.getByRole("button", { name: common.save }));
  await screen.findByText("Cities");
  expect(rows[0]?.cases[0]?.expectedKeywords).toEqual(["Paris", "France"]);
  const caseId = rows[0]?.cases[0]?.id;
  fireEvent.click(screen.getByRole("button", { name: "Actions for Cities" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: common.edit }));
  const edit = within(await screen.findByRole("dialog"));
  fireEvent.input(edit.getByLabelText(/Dataset name/), { target: { value: "Cities v2" } });
  fireEvent.click(edit.getByRole("button", { name: common.save }));
  await screen.findByText("Cities v2");
  expect(rows[0]?.cases[0]?.id).toBe(caseId);
  fireEvent.click(screen.getByRole("button", { name: `${t.trigger} Cities v2` }));
  const baseline = within(await screen.findByRole("dialog"));
  const selected = baseline.getByRole("combobox", { name: t.version });
  expect(selected.textContent).toContain("v3 (Current)");
  fireEvent.click(selected);
  expect(await screen.findByRole("option", { name: "v3 (Current)" })).toBeTruthy();
  fireEvent.click(await screen.findByRole("option", { name: "v2" }));
  fireEvent.click(baseline.getByRole("button", { name: t.start }));
  await screen.findByRole("checkbox", { name: /Select run from/ });
  fireEvent.click(screen.getByRole("button", { name: t.trigger }));
  const dialog = within(await screen.findByRole("dialog"));
  const version = () => dialog.getByRole("combobox", { name: t.version });
  const agent = () => dialog.getByRole("combobox", { name: /Agent/ });
  fireEvent.click(agent());
  fireEvent.click(await screen.findByRole("option", { name: "New agent" }));
  expect(version().textContent).toContain("Draft");
  fireEvent.click(agent());
  fireEvent.click(await screen.findByRole("option", { name: "Copilot" }));
  expect(version().textContent).toContain("v3 (Current)");
  fireEvent.click(version());
  fireEvent.click(await screen.findByRole("option", { name: "Draft (based on v3)" }));
  fireEvent.click(dialog.getByRole("combobox", { name: t.candidate }));
  fireEvent.click(await screen.findByRole("option", { name: "Candidate" }));
  fireEvent.click(dialog.getByRole("button", { name: t.start }));
  await waitFor(() =>
    expect(screen.getAllByRole("checkbox", { name: /Select run from/ })).toHaveLength(2),
  );
  expect(screen.getByText("v2")).toBeDefined();
  expect(screen.getByText("Draft (based on v3)")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: `${t.results} copilot (#base)` }));
  expect(await screen.findByText("Berlin")).toBeDefined();
  expect(screen.getByText("v2")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: t.history }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /^Select run from .+ \(#base\)$/ }));
  await screen.findByRole("checkbox", { name: t.base });
  fireEvent.click(screen.getByRole("checkbox", { name: /^Select run from .+ \(#target\)$/ }));
  await screen.findByRole("checkbox", { name: t.target });
  fireEvent.click(screen.getByRole("button", { name: t.compare }));
  expect(await screen.findByText("Paris")).toBeDefined();
  expect(screen.getByText("Berlin")).toBeDefined();
  expect(screen.getByText("+100")).toBeDefined();
  expect(screen.getByText("v2")).toBeDefined();
  expect(screen.getByText("Draft (based on v3)")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: t.back }));
  fireEvent.click(screen.getByRole("button", { name: "Actions for Cities v2" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: common.delete }));
  fireEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: common.deleteConfirm,
    }),
  );
  await waitFor(() => expect(screen.queryByText("Cities v2")).toBeNull());
  expect(rows).toEqual([]);
});

const approval = {
  interruptId: "write-1",
  threadId: "thread-1",
  runId: "run_01",
  toolName: "createNoticeDraft",
  agentId: "copilot",
  automationId: 5,
  status: "pending" as const,
  originalArgs: { title: "Draft" },
  decision: null,
  decisionReason: null,
  approverName: null,
  requestedAt: "2026-12-18T08:00:01.000Z",
  notifiedAt: null,
  decidedAt: null,
  expiresAt: "2099-12-18T08:00:01.000Z",
};
it("opens the selected approval when the same tool has two pending requests", async () => {
  const second = { ...approval, interruptId: "write-2", originalArgs: { title: "Second draft" } };
  server.use(
    emptyRuns,
    api.get("/api/agents/approvals", ({ response }) =>
      response(200).json({ items: [approval, second], total: 2, page: 1, pageSize: 20 }),
    ),
    api.get("/api/agents/approvals/{interruptId}", ({ params, response }) =>
      response(200).json(params.interruptId === "write-2" ? second : approval),
    ),
  );
  render(<ConsoleHarness />);
  fireEvent.click(await screen.findByRole("tab", { name: /Approval inbox.*2/ }));
  await screen.findAllByText(approval.toolName);
  const names = uiAgent
    .snapshot()
    .filter((item) => !item.offPage && item.label?.includes("createNoticeDraft"))
    .map((item) => item.label);
  expect(names).toHaveLength(4);
  expect(names).toEqual(
    expect.arrayContaining([
      "Open request for createNoticeDraft (write-1)",
      "Open request for createNoticeDraft (write-2)",
      "Review createNoticeDraft (write-1)",
      "Review createNoticeDraft (write-2)",
    ]),
  );
  await performAgentAction({
    ref: "Open request for createNoticeDraft (write-2)",
    action: "press",
  });
  const drawer = within(await screen.findByRole("dialog"));
  const args = await drawer.findByLabelText<HTMLTextAreaElement>("Arguments (JSON)");
  expect(JSON.parse(args.value)).toEqual({ title: "Second draft" });
});

function mockInbox() {
  server.use(
    emptyRuns,
    api.get("/api/agents/approvals", ({ request, response }) => {
      const expired = new URL(request.url).searchParams.get("status") === "expired";
      return response(200).json({
        items: expired ? [] : [approval],
        total: expired ? 0 : 1,
        page: 1,
        pageSize: 20,
      });
    }),
    api.get("/api/agents/approvals/{interruptId}", ({ response }) => response(200).json(approval)),
    api.post("/api/agents/approvals/{interruptId}/decide", ({ response }) =>
      response(202).json({ accepted: true }),
    ),
  );
}
it("filters approvals and sends reviewed arguments and a reason from the drawer", async () => {
  mockInbox();
  render(<ConsoleHarness />);
  fireEvent.click(await screen.findByRole("tab", { name: /Approval inbox.*1/ }));
  expect(await screen.findByText("createNoticeDraft")).toBeTruthy();
  fireEvent.click(screen.getByText("Expired"));
  await waitFor(() => expect(screen.queryByText("createNoticeDraft")).toBeNull());
  fireEvent.click(screen.getByText("All"));
  fireEvent.click(await screen.findByText("createNoticeDraft"));
  const drawer = within(await screen.findByRole("dialog"));
  fireEvent.change(await drawer.findByLabelText("Arguments (JSON)"), {
    target: { value: '{"title":"Edited"}' },
  });
  expect(drawer.getByText("Draft")).toBeTruthy();
  fireEvent.input(drawer.getByLabelText("Reason"), { target: { value: "Verified" } });
  await confirmAgentAction("Approve", "Allow createNoticeDraft to run", () =>
    expect(requestPaths("POST")).toEqual([]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(requestPaths("POST")).toEqual(["/api/agents/approvals/write-1/decide"]);
  expect(await calls.find((r) => r.method === "POST")!.json()).toEqual({
    decision: "approve",
    editedArgs: { title: "Edited" },
    reason: "Verified",
  });
});

it("requires confirmation before rejecting the tool in the approval inbox", async () => {
  mockInbox();
  render(<ConsoleHarness />);
  fireEvent.click(await screen.findByRole("tab", { name: /Approval inbox.*1/ }));
  fireEvent.click(await screen.findByText("createNoticeDraft"));
  await screen.findByRole("button", { name: "Reject" });
  await confirmAgentAction("Reject", "Prevent createNoticeDraft from running", () =>
    expect(requestPaths("POST")).toEqual([]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(requestPaths("POST")).toEqual(["/api/agents/approvals/write-1/decide"]);
  expect(await calls.find((r) => r.method === "POST")!.json()).toEqual({ decision: "reject" });
});

it("blocks the console before mounting any queries during Impersonation", async () => {
  const requests = vi.fn();
  server.events.on("request:start", requests);
  try {
    render(<ConsoleHarness impersonated />);
    expect((await screen.findByRole("alert")).textContent).toContain(labels.impersonationBlocked);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(requests).not.toHaveBeenCalled();
  } finally {
    server.events.removeListener("request:start", requests);
  }
});

it("reviews ordered Run Evidence, follows a resume and downloads the selected chain", async () => {
  const download = vi.spyOn(transfer, "triggerBrowserBlobDownload").mockImplementation(() => {});
  const item = { ...SAMPLE_RUN_ITEM, threadDeleted: true };
  const first = { ...SAMPLE_RUN_DETAIL, ...item, status: "interrupted" as const };
  const second = {
    ...SAMPLE_RUN_DETAIL,
    runId: "run_02",
    parentRunId: first.runId,
    definitionVersionNumber: 5,
  };
  const call = {
    sequence: 1,
    toolCallId: "kb",
    agentSlug: "reader",
    delegationPath: ["research", "reader"],
    definitionVersionNumber: 3,
    toolName: "lookup",
    kind: "builtin" as const,
    riskLevel: "read",
    status: "completed",
    durationMs: 23,
    fromCache: true,
    interruptId: null,
    argsSummary: { query: "policy" },
    argsTruncated: false,
    argsOriginalBytes: 24,
    outputSummary: "preview",
    outputTruncated: true,
    outputOriginalBytes: 8192,
    errorCode: null,
    errorMessage: null,
  };
  const requests: string[] = [];
  server.use(
    api.get("/api/agent/runs", ({ response }) =>
      response(200).json({ items: [item], total: 1, page: 1, pageSize: 20 }),
    ),
    api.get("/api/agent/runs/{runId}", ({ params, response }) =>
      response(200).json({
        ...(params.runId === first.runId ? first : second),
        chain: [first, second].map((run) => ({ ...run, isCurrent: params.runId === run.runId })),
        authzSnapshot: {
          userId: item.userId,
          deptId: 10,
          deptName: "Historic department",
          isSuperAdmin: false,
          roleCodes: ["operator"],
          dataScopes: [{ roleCode: "operator", dataScope: "SELF", customDeptCount: 0 }],
          authChannel: "api_key",
          apiKeyId: "private-key-id",
          apiKeyScoped: true,
          automationId: null,
          permissionCount: 11,
        },
        toolCalls: [
          call,
          {
            ...call,
            sequence: 2,
            toolName: "writeReview",
            toolCallId: "tc_01",
            interruptId: "int_01",
            fromCache: false,
            delegationPath: [],
            outputSummary: null,
          },
        ],
        retrievals: [
          {
            sequence: 1,
            toolCallId: "kb",
            agentSlug: "reader",
            delegationPath: call.delegationPath,
            definitionVersionNumber: 3,
            knowledgeBaseId: 1,
            knowledgeBaseName: "Policies",
            documentId: 2,
            documentName: "Manual",
            headingPath: ["Escalations"],
            ordinal: 2,
            location: { unit: "page", start: 1, end: 2 },
            hybridScore: 0.72,
            rerankScore: 0.9,
            rerankStatus: "applied",
            excerpt: "hidden text",
            excerptRedacted: true,
          },
        ],
      }),
    ),
    api.get("/api/agent/runs/{runId}/export", ({ request, params }) => {
      const format = new URL(request.url).searchParams.get("format");
      requests.push(params.runId + "/" + format);
      return new Response("evidence", {
        headers: { "Content-Disposition": 'attachment; filename="review.txt"' },
      });
    }),
  );
  render(
    <ConsoleHarness
      authz={makeAuthz({ permissions: [PERMISSIONS.AGENT_RUN_LIST, PERMISSIONS.AGENT_RUN_EXPORT] })}
    />,
  );
  await screen.findByText(labels.deleted);
  expect(screen.getByText("v4")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: `Open run ${item.threadId} (#${item.runId})` }),
  );
  const sheet = within(await screen.findByRole("dialog"));
  await sheet.findByText(labels.snapshot);
  for (const label of [
    "operator",
    "Historic department",
    en.dataScopes.SELF,
    labels.narrowed,
    labels.timeline,
    labels.cached,
    "v3",
    "Manual",
    labels.masked,
  ])
    expect(sheet.getByText(label)).toBeTruthy();
  expect(sheet.getByText(/research → reader/)).toBeTruthy();
  expect(sheet.getByText(/Escalations/)).toBeTruthy();
  expect(sheet.getByRole("link", { name: "Tool call 1" }).getAttribute("href")).toBe("#tool-1");
  expect(sheet.queryByText("hidden text")).toBeNull();
  expect(
    sheet.getByText("lookup").compareDocumentPosition(sheet.getByText("writeReview")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(sheet.getByRole("link", { name: "int_01" }).getAttribute("href")).toBe(
    "#interrupt-int_01",
  );
  const output = sheet.getByText(labels.truncated).closest("summary")!;
  expect(output.textContent).toContain("8.00 KB");
  fireEvent.click(output);
  expect(sheet.getByText("preview")).toBeTruthy();
  fireEvent.click(sheet.getByRole("button", { name: /2\. Completed/ }));
  expect(await sheet.findByText(second.runId)).toBeTruthy();
  expect(sheet.getByText("v5")).toBeTruthy();
  for (const name of ["Export JSON", "Export Markdown"]) {
    fireEvent.click(sheet.getByRole("button", { name }));
    await waitFor(() =>
      expect(sheet.getByRole("button", { name }).hasAttribute("disabled")).toBe(false),
    );
  }
  expect(requests).toEqual(["run_02/json", "run_02/markdown"]);
  expect(download).toHaveBeenCalledWith(expect.anything(), "review.txt");
});
