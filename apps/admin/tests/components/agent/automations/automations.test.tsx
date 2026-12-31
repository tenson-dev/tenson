// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AutomationEditorDialog } from "@/components/agent/automations/automation-form";
import {
  buildCron,
  parseSchedule,
  type Automation,
  type AutomationOptions,
} from "@/components/agent/automations/automation-schedule";
import { ScheduleLaunch } from "@/components/agent/automations/schedule-launch";
import { HeaderNotificationCenter } from "@/components/layout/header-notification-center";
import en from "@/i18n/messages/en-US";
import { AuthzProvider } from "@/lib/auth/authz";
import { AutomationWorkspace } from "@/routes/_dashboard/agent/automations";

import {
  agent as uiAgent,
  confirmAgentAction,
  performAgentAction,
} from "../../../support/agent-confirmation";
import { catalogs } from "../../../support/locales";
import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../../support/api-server"));

const navigate = vi.fn();
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRouter: () => ({ navigate }),
  Link: ({
    children,
    to,
    search,
    "aria-label": label,
  }: {
    children: ReactNode;
    to: string;
    search: Record<string, string>;
    "aria-label"?: string;
  }) => (
    <a aria-label={label} href={to + "?" + new URLSearchParams(search).toString()}>
      {children}
    </a>
  ),
}));
const options: AutomationOptions = {
  agents: [{ slug: "copilot", name: "Copilot" }],
  mailConfigured: true,
  userEmail: "alice@example.test",
  defaultTimezone: "Asia/Shanghai",
};
const at = "2026-12-18T01:00:00.000Z";
const rule: Automation = {
  id: 42,
  triggerType: "cron",
  runAt: null,
  accessLevel: "confirm",
  carryLastResult: false,
  approvalTimeoutMinutes: 1440,
  pausedReason: null,
  consecutiveFailures: 0,
  name: "Daily report",
  agentSlug: "copilot",
  agentName: "Copilot",
  status: "enabled",
  description: null,
  cronExpression: "0 9 * * *",
  timezone: "Asia/Shanghai",
  delivery: {},
  prompt: "Summarize yesterday",
  timeoutMs: 300000,
  overlapPolicy: "skip",
  createdAt: at,
  updatedAt: at,
  lastRun: null,
  lastTriggeredAt: null,
  lastSucceededAt: null,
  nextRunAt: at,
};
let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
  server.use(
    api.get("/api/agents/{agentId}/capabilities", ({ response }) =>
      response(200).json({
        chatReady: true,
        chatEnabled: true,
        allowSessionModelOverride: false,
        defaultChat: null,
        models: [],
        memoryEnabled: false,
        transcriptionEnabled: false,
      }),
    ),
    api.get("/api/agent/automations/{id}/grants", ({ response }) =>
      response(200).json({ grants: [], candidates: [] }),
    ),
    api.get("/api/agent/automations/cron-preview", ({ response }) =>
      response(200).json({
        timezone: "Asia/Shanghai",
        nextRuns: Array.from({ length: 5 }, (_, i) =>
          new Date(Date.parse(at) + 86400000 * i).toISOString(),
        ),
      }),
    ),
  );
});
afterEach(() => {
  cleanup();
  unbind();
});
function show(children: ReactNode, locale: keyof typeof catalogs = "en-US") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IntlProvider locale={locale} messages={catalogs[locale]} timeZone="UTC">
        <AuthzProvider
          initialAuthz={{
            userId: "user",
            deptId: 1,
            deptPath: "1",
            deptName: "HQ",
            isSuperAdmin: false,
            roleCodes: [],
            permissions: [
              PERMISSIONS.AGENT_CHAT,
              PERMISSIONS.AGENT_AUTOMATION_CREATE,
              PERMISSIONS.AGENT_AUTOMATION_UPDATE,
              PERMISSIONS.AGENT_AUTOMATION_RUN,
              PERMISSIONS.AGENT_AUTOMATION_DELETE,
              PERMISSIONS.AGENT_AUTOMATION_LIST,
            ],
            dataScopes: [],
          }}
        >
          {children}
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

it.each([
  ["daily", "30 9 * * *"],
  ["weekly", "15 21 * * 0"],
  ["weekly", "0 8 * * 1,3,5"],
  ["monthly", "0 12 31 * *"],
  ["hourly", "0 */4 * * *"],
  ["custom", "0 0 8 * * 1-5"],
])("round trips %s without changing the schedule", (frequency, cron) => {
  const draft = parseSchedule(cron);
  expect(draft.frequency).toBe(frequency);
  expect(buildCron(draft)).toBe(cron);
});
it("shows the personal email and previews the next run without setup", async () => {
  show(<AutomationEditorDialog editing={null} options={options} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("tab", { name: "Run & notify" }));
  expect(screen.getByText(options.userEmail)).toBeDefined();
  expect(screen.getByText(en.agent.automations.privateHint)).toBeDefined();
  expect(screen.queryByText(/Service Account|Webhook|Recipients/i)).toBeNull();
  expect(await screen.findByText(/9:00:00 AM/)).toBeDefined();
  expect(
    Object.fromEntries(
      new URL(calls.find((call) => call.url.includes("/cron-preview"))!.url).searchParams,
    ),
  ).toMatchObject({
    expression: "0 9 * * *",
    timezone: "Asia/Shanghai",
  });
});
it("disables email delivery when mail is not configured", async () => {
  show(
    <AutomationEditorDialog
      editing={null}
      options={{ ...options, mailConfigured: false }}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Run & notify" }));
  expect(screen.getByText(en.agent.automations.mailUnavailable)).toBeDefined();
  expect(
    screen.getByRole("switch", { name: en.agent.automations.email }).hasAttribute("disabled"),
  ).toBe(true);
});
it("creates a daily automation with personal settings only", async () => {
  let body: unknown;
  server.use(
    api.post("/api/agent/automations", async ({ request, response }) => {
      body = await request.json();
      return response(201).json(rule);
    }),
  );
  const close = vi.fn();
  show(<AutomationEditorDialog editing={null} options={options} onClose={close} />);
  fireEvent.input(screen.getByRole("textbox", { name: /^Name/ }), {
    target: { value: rule.name },
  });
  for (const [name, option] of [[/Agent/, "Copilot"]] as const) {
    fireEvent.keyDown(screen.getByRole("combobox", { name }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: option }));
  }
  fireEvent.input(screen.getByRole("textbox", { name: /Instructions/ }), {
    target: { value: rule.prompt },
  });
  await screen.findByText(/9:00:00 AM/);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(body).toEqual({
    name: rule.name,
    triggerType: "cron",
    runAt: null,
    accessLevel: "confirm",
    carryLastResult: false,
    approvalTimeoutMinutes: 1440,
    description: null,
    prompt: rule.prompt,
    agentSlug: "copilot",
    timezone: options.defaultTimezone,
    cronExpression: "0 9 * * *",
    status: "enabled",
    timeoutMs: 300000,
    overlapPolicy: "skip",
    delivery: {},
  });
});

it("carries the visual time into custom Cron and previews the edited expression", async () => {
  show(<AutomationEditorDialog editing={rule} options={options} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("tab", { name: "Schedule" }));
  fireEvent.input(screen.getByLabelText(/^Time\b(?! zone)/), { target: { value: "13:45" } });
  const frequency = screen.getByRole("combobox", { name: /Frequency/ });
  fireEvent.keyDown(frequency, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Custom Cron" }));
  const cron = await screen.findByRole<HTMLInputElement>("textbox", { name: /Cron expression/ });
  expect(cron.value).toBe("45 13 * * *");
  fireEvent.input(cron, { target: { value: "15 6 * * 1-5" } });
  await waitFor(() =>
    expect(new URL(calls.at(-1)!.url).searchParams.get("expression")).toBe("15 6 * * 1-5"),
  );
  expect(await screen.findAllByText(/9:00:00 AM/)).toHaveLength(6);
});
it("inserts a literal variable and saves multiple weekdays with the selected access level", async () => {
  let patch: unknown;
  server.use(
    api.patch("/api/agent/automations/{id}", async ({ request, response }) => {
      patch = await request.json();
      return response(200).json(rule);
    }),
  );
  const close = vi.fn();
  show(<AutomationEditorDialog editing={rule} options={options} onClose={close} />);
  const prompt = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Instructions/ });
  prompt.setSelectionRange(10, rule.prompt.length);
  fireEvent.click(screen.getByRole("button", { name: "{{last_success_at}}" }));
  expect(prompt.value).toBe("Summarize {{last_success_at}}");
  fireEvent.click(screen.getByRole("tab", { name: "Schedule" }));
  fireEvent.keyDown(screen.getByRole("combobox", { name: /Frequency/ }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Weekly" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Wednesday" }));
  await waitFor(() =>
    expect(new URL(calls.at(-1)!.url).searchParams.get("expression")).toBe("0 9 * * 1,3"),
  );
  fireEvent.click(screen.getByRole("tab", { name: "Run & notify" }));
  fireEvent.click(screen.getByRole("radio", { name: "Read only" }));
  expect(screen.queryByText(en.agent.automations.approvalTimeout)).toBeNull();
  fireEvent.click(screen.getByRole("switch", { name: en.agent.automations.carry }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(patch).toEqual({
    accessLevel: "read_only",
    carryLastResult: true,
    cronExpression: "0 9 * * 1,3",
    prompt: "Summarize {{last_success_at}}",
  });
});

it("previews a one-time run in the selected zone without requesting Cron", async () => {
  show(
    <AutomationEditorDialog
      editing={{
        ...rule,
        triggerType: "once",
        cronExpression: "",
        runAt: "2099-01-01T01:00:00.000Z",
      }}
      options={options}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Schedule" }));
  expect(await screen.findByText(/9:00:00 AM/)).toBeDefined();
  expect(screen.getByText(en.agent.automations.once)).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(calls.some((c) => c.url.includes("cron-preview"))).toBe(false);
});
it("saves only enabled personal channels without recipients", async () => {
  let body: unknown;
  server.use(
    api.patch("/api/agent/automations/{id}", async ({ request, response }) => {
      body = await request.json();
      return response(200).json(rule);
    }),
  );
  const close = vi.fn();
  show(<AutomationEditorDialog editing={rule} options={options} onClose={close} />);
  await screen.findByText(/9:00:00 AM/);
  fireEvent.click(screen.getByRole("tab", { name: "Run & notify" }));
  fireEvent.click(screen.getByRole("switch", { name: "Notice" }));
  const save = screen.getByRole("button", { name: "Save" });
  fireEvent.click(save);
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(body).toEqual({ delivery: { notice: { enabled: true } } });
});

it("targets a shorter automation name without matching its backup or guarding a normal switch", async () => {
  const backup = { ...rule, id: 43, name: "Daily report backup" };
  let current = rule;
  const updates: unknown[] = [];
  server.use(
    api.get("/api/agent/automations/options", ({ response }) => response(200).json(options)),
    api.get("/api/agent/automations", ({ response }) =>
      response(200).json({ items: [backup, current], total: 2, page: 1, pageSize: 20 }),
    ),
    api.get("/api/agent/automations/{id}/runs", ({ response }) =>
      response(200).json({ items: [], total: 0, page: 1, pageSize: 10 }),
    ),
    api.patch("/api/agent/automations/{id}/status", async ({ params, request, response }) => {
      const body = await request.json();
      updates.push({ id: Number(params.id), body });
      current = { ...rule, ...body };
      return response(200).json(current);
    }),
  );
  show(<AutomationWorkspace />);
  await screen.findByText(backup.name);
  await performAgentAction({
    ref: "Enable Daily report (#42)",
    action: "setChecked",
    args: [false],
  });
  await waitFor(() =>
    expect(
      screen
        .getByRole("switch", { name: "Enable Daily report (#42)" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(updates).toEqual([{ id: 42, body: { status: "paused" } }]);
  await performAgentAction({ ref: "View automation Daily report (#42)", action: "press" });
  await screen.findByRole("dialog", { name: "Daily report" });
});

it("opens personal briefings, links the exact Thread and switches the selected automation", async () => {
  const second = {
    ...rule,
    id: 43,
    name: "Weekly report",
    status: "paused" as const,
    nextRunAt: null,
  };
  let trigger: unknown;
  server.use(
    api.get("/api/agent/automations/options", ({ response }) => response(200).json(options)),
    api.get("/api/agent/automations", ({ request, response }) => {
      const query = new URL(request.url).searchParams;
      const items = query.get("status") === "paused" ? [second] : [rule, second];
      return response(200).json({ items, total: items.length, page: 1, pageSize: 20 });
    }),
    api.get("/api/agent/automations/{id}/runs", ({ params, response }) => {
      const items =
        Number(params.id) === 42
          ? [
              {
                runId: "run-42",
                threadId: "thread-42",
                agentId: "reports",
                startedAt: new Date().toISOString(),
                finishedAt: new Date().toISOString(),
                durationMs: 0,
                triggerType: "scheduled" as const,
                status: "completed" as const,
                skipDelivery: false,
                failure: null,
                summary: "Morning findings",
                deliveryResults: [{ channel: "notice" as const, status: "sent" as const }],
                modelId: "model",
                modelName: "Reports model",
                totalTokens: 173,
                toolNames: ["countMyConversations"],
              },
            ]
          : [];
      return response(200).json({ items, total: items.length, page: 1, pageSize: 10 });
    }),
    api.post("/api/agent/automations/{id}/run", async ({ request, response }) => {
      trigger = await request.json();
      return response(202).json({ accepted: true });
    }),
  );
  show(<AutomationWorkspace automationId={42} runId="run-42" />);
  const summary = await screen.findByText("Morning findings");
  expect(summary.closest("li")?.getAttribute("aria-current")).toBe("true");
  expect(screen.getByRole("heading", { name: "Today" })).toBeDefined();
  expect(screen.getByText("Notice · Sent")).toBeDefined();
  expect(screen.getByRole("link", { name: "View full conversation" }).getAttribute("href")).toBe(
    "/agent/chat?agentId=reports&threadId=thread-42",
  );
  fireEvent.click(screen.getByRole("button", { name: "Technical details" }));
  expect(await screen.findByText("countMyConversations")).toBeDefined();
  expect(screen.getByText(/Reports model · 173 tokens/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Instructions" }));
  expect(screen.getByRole("button", { name: "Instructions" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const labels = uiAgent
    .snapshot()
    .filter((item) => !item.offPage)
    .map((item) => item.label);
  for (const name of ["Daily report (#42)", "Weekly report (#43)"]) {
    for (const action of ["View automation", "Run now", "Edit", "Delete", "Enable"]) {
      const label = `${action} ${name}`;
      expect(
        labels.filter((value) => value === label),
        label,
      ).toHaveLength(1);
    }
  }
  await performAgentAction({ ref: "View automation Weekly report (#43)", action: "press" });
  fireEvent.click(await screen.findByRole("button", { name: "Try a test run" }));
  expect(trigger).toBeUndefined();
  const confirmation = await screen.findByRole("alertdialog");
  fireEvent.click(within(confirmation).getByRole("button", { name: "Confirm test run" }));
  await waitFor(() => expect(trigger).toEqual({ skipDelivery: true }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  fireEvent.click(await screen.findByRole("radio", { name: "Paused" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "View automation Daily report (#42)" })).toBeNull(),
  );
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Weekly" } });
  await waitFor(() =>
    expect(calls.some((c) => new URL(c.url).searchParams.get("keyword") === "Weekly")).toBe(true),
  );
  expect(calls.some((c) => c.url.includes("/api/agent/runs"))).toBe(false);
});

describe.each([
  ["zh-CN", "确认运行", "确认试跑"],
  ["en-US", "Confirm run", "Confirm test run"],
  ["ja-JP", "実行を確定", "テスト実行を確定"],
] as const)("automation actions in %s", (locale, run, test) => {
  it.each(["run", "test", "delete"] as const)(
    "confirms the automation %s before sending it",
    async (kind) => {
      const {
        agent: { automations: t },
        system,
      } = catalogs[locale];
      const labels = { run, test, delete: system.common.deleteConfirm };
      const actions: unknown[] = [];
      server.use(
        api.get("/api/agent/automations/options", ({ response }) => response(200).json(options)),
        api.get("/api/agent/automations", ({ response }) =>
          response(200).json({ items: [rule], total: 1, page: 1, pageSize: 20 }),
        ),
        api.get("/api/agent/automations/{id}/runs", ({ response }) =>
          response(200).json({ items: [], total: 0, page: 1, pageSize: 10 }),
        ),
        api.post("/api/agent/automations/{id}/run", async ({ params, request, response }) => {
          actions.push({ id: Number(params.id), body: await request.json() });
          return response(202).json({ accepted: true });
        }),
        api.delete("/api/agent/automations/{id}", ({ params, response }) => {
          actions.push({ id: Number(params.id) });
          return response(200).json({ deleted: true });
        }),
      );
      show(<AutomationWorkspace automationId={rule.id} />, locale);
      const sheet = within(await screen.findByRole("dialog", { name: rule.name }));
      if (kind === "delete") {
        fireEvent.click(sheet.getByRole("button", { name: t.moreActions }));
        fireEvent.click(await screen.findByRole("menuitem", { name: t.delete }));
      } else {
        fireEvent.click(sheet.getByRole("button", { name: t[kind] }));
      }
      await screen.findByRole("alertdialog");
      await confirmAgentAction(labels[kind], rule.name, () => expect(actions).toEqual([]));
      await waitFor(() =>
        expect(actions).toEqual([
          kind === "delete"
            ? { id: rule.id }
            : { id: rule.id, body: { skipDelivery: kind === "test" } },
        ]),
      );
    },
  );
});

it("never requests private options, rules or history during Impersonation", () => {
  show(<AutomationWorkspace impersonated />);
  expect(screen.getByText(en.agent.automations.impersonationBlocked)).toBeDefined();
  expect(calls.some((c) => c.url.includes("/automations"))).toBe(false);
});

it("shows full-width starter templates when empty and prefills the form on click", async () => {
  server.use(
    api.get("/api/agent/automations/options", ({ response }) => response(200).json(options)),
    api.get("/api/agent/automations", ({ response }) =>
      response(200).json({ items: [], total: 0, page: 1, pageSize: 20 }),
    ),
  );
  show(<AutomationWorkspace />);
  const templateButton = await screen.findByRole("button", {
    name: new RegExp(en.agent.automations.templates.morningName),
  });
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(templateButton);
  const createDialog = await screen.findByRole("dialog");
  fireEvent.click(within(createDialog).getByRole("button", { name: "Configure manually" }));
  const nameInput = await screen.findByRole<HTMLInputElement>("textbox", { name: /^Name/ });
  expect(nameInput.value).toBe(en.agent.automations.templates.morningName);
  const promptInput = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Instructions/ });
  expect(promptInput.value).toContain(en.agent.automations.templates.morningPrompt);
  fireEvent.click(screen.getByRole("tab", { name: "Run & notify" }));
  expect(screen.getByRole("switch", { name: "Notice" }).getAttribute("aria-checked")).toBe("true");
});

it("opens the AI guide and submits a schedule in the browser time zone", async () => {
  const start = vi.fn();
  server.use(
    api.get("/api/agent/automations/options", ({ response }) => response(200).json(options)),
    api.get("/api/agent/automations", ({ response }) =>
      response(200).json({ items: [rule], total: 1, page: 1, pageSize: 20 }),
    ),
  );
  show(
    <ScheduleLaunch value={{ start, consumed: vi.fn() }}>
      <AutomationWorkspace />
    </ScheduleLaunch>,
  );
  await screen.findByText(rule.name);
  const create = screen.getAllByRole("button", { name: en.agent.automations.create });
  expect(create).toHaveLength(2);
  fireEvent.click(create[1]!);
  fireEvent.change(await screen.findByRole("textbox", { name: en.agent.automations.describe }), {
    target: { value: "Daily at noon" },
  });
  fireEvent.click(screen.getByRole("button", { name: en.agent.automations.ask }));
  expect(start).toHaveBeenCalledWith(
    expect.stringContaining(Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  expect(start).toHaveBeenCalledWith(expect.stringContaining("Daily at noon"));
});
it.each([
  [
    "en-US",
    "Grant createNoticeDraft",
    "Revoke createNoticeDraft",
    "Allow this automation to use createNoticeDraft without further approval.",
    "Revoke ongoing access to createNoticeDraft",
  ],
  [
    "zh-CN",
    "授权 createNoticeDraft",
    "撤销 createNoticeDraft",
    "允许此自动化后续调用「createNoticeDraft」时免于逐次审批。",
    "撤销「createNoticeDraft」的持续授权",
  ],
  [
    "ja-JP",
    "createNoticeDraft を許可",
    "createNoticeDraft を取り消す",
    "この自動化で今後「createNoticeDraft」を個別の承認なしに実行できるようにします。",
    "「createNoticeDraft」の継続的な許可を取り消します。",
  ],
] as const)(
  "grants and revokes the selected tool in %s",
  async (locale, createName, revokeName, createEffect, revokeEffect) => {
    const writes: unknown[] = [];
    let granted = false;
    const candidate = { toolName: "createNoticeDraft", riskLevel: "write" as const };
    const grant = { ...candidate, id: 12, createdAt: at };
    const otherGrant = { ...grant, toolName: "updateNoticeDraft", id: 11 };
    const otherCandidate = { ...candidate, toolName: "triggerScheduledJobRun" };
    server.use(
      api.get("/api/agent/automations/options", ({ response }) => response(200).json(options)),
      api.get("/api/agent/automations", ({ response }) =>
        response(200).json({ items: [rule], total: 1, page: 1, pageSize: 20 }),
      ),
      api.get("/api/agent/automations/{id}/runs", ({ response }) =>
        response(200).json({ items: [], total: 0, page: 1, pageSize: 10 }),
      ),
      api.get("/api/agent/automations/{id}/grants", ({ response }) =>
        response(200).json({
          grants: granted ? [otherGrant, grant] : [otherGrant],
          candidates: granted ? [otherCandidate] : [otherCandidate, candidate],
        }),
      ),
      api.post("/api/agent/automations/{id}/grants", async ({ params, request, response }) => {
        writes.push({ id: Number(params.id), body: await request.json() });
        granted = true;
        return response(201).json(grant);
      }),
      api.delete("/api/agent/automations/{id}/grants/{grantId}", ({ params, response }) => {
        writes.push({ id: Number(params.id), grantId: Number(params.grantId) });
        granted = false;
        return response(200).json({ deleted: true });
      }),
    );
    show(<AutomationWorkspace automationId={42} />, locale);
    const t = catalogs[locale].agent.automations;
    await screen.findByRole("button", { name: new RegExp(t.grants + ".*2") });
    const controls = uiAgent.snapshot().filter((entry) => !entry.offPage);
    for (const label of [t.moreActions, t.grants]) {
      expect
        .soft(
          controls.filter((entry) => entry.label?.startsWith(label)),
          label,
        )
        .toHaveLength(1);
    }
    await performAgentAction({ ref: t.grants, action: "setOpen", args: [true] });
    await screen.findByRole("button", { name: createName });
    const creation = { id: 42, body: { toolName: "createNoticeDraft" } };
    await confirmAgentAction(createName, createEffect, () => {
      expect(writes).toEqual([]);
    });
    await screen.findByRole("button", { name: revokeName });
    await confirmAgentAction(revokeName, revokeEffect, () => {
      expect(writes).toEqual([creation]);
      expect(calls.some((r) => r.method === "DELETE")).toBe(false);
    });
    await screen.findByRole("button", { name: createName });
    expect(granted).toBe(false);
    expect(writes).toEqual([creation, { id: 42, grantId: 12 }]);
  },
);
it("prioritizes pending approvals in the Notification Center and follows an unread Notice", async () => {
  const actionUrl = "/agent/automations?automationId=42&runId=r42";
  let read = false;
  let approved = false;
  server.use(
    api.get("/api/dictionaries/by-code/{code}", ({ params, response }) =>
      response(200).json({ code: String(params.code), items: [] }),
    ),
    api.post("/api/agents/approvals/{interruptId}/decide", async ({ response, request }) => {
      approved = (await request.json()).decision === "approve";
      return response(202).json({ accepted: true });
    }),
    api.get("/api/agent/approvals/pending-mine", ({ response }) =>
      response(200).json({
        items: approved
          ? []
          : [
              {
                originalArgs: { title: "Briefing" },
                interruptId: "a",
                automationId: 42,
                runId: "r42",
                threadId: "t42",
                agentId: "copilot",
                toolName: "createNoticeDraft",
                decision: null,
                decisionReason: null,
                approverName: null,
                requestedAt: at,
                decidedAt: null,
                notifiedAt: null,
                status: "pending",
                expiresAt: "2099-01-01T00:00:00Z",
              },
            ],
        total: approved ? 0 : 1,
        page: 1,
        pageSize: 100,
      }),
    ),
    api.get("/api/notifications", ({ response }) =>
      response(200).json({
        items: [
          {
            id: "event-1",
            topicKey: "ops.webhook_health",
            group: "ops",
            eventType: "webhook.health_degraded",
            severity: "warning",
            title: "Webhook warning",
            actionUrl: null,
            createdAt: at,
            readAt: null,
          },
        ],
        unreadCount: 1,
        total: 1,
        page: 1,
        pageSize: 1,
        groups: ["ops"],
      }),
    ),
    api.get("/api/notices/inbox", ({ response }) =>
      response(200).json({
        items: [
          {
            id: 1,
            publicationNumber: 1,
            title: "Linked briefing",
            noticeType: "notice",
            actionUrl,
            excerpt: "Summary",
            isRead: read,
            publishedAt: at,
            publishedByName: null,
            publishedByArchived: false,
            readAt: null,
          },
        ],
        total: 1,
        unreadCount: read ? 0 : 1,
        page: 1,
        pageSize: 10,
      }),
    ),
    api.post("/api/notices/inbox/{id}/read", ({ response }) => {
      read = true;
      return response(200).json({
        noticeId: 1,
        publicationNumber: 1,
        read: true,
        readAt: at,
        unreadCount: 0,
      });
    }),
  );
  show(<HeaderNotificationCenter />);
  await waitFor(() => expect(screen.getByTestId("notice-unread-badge").textContent).toBe("3"));
  fireEvent.click(screen.getByTestId("notice-unread-badge"));
  expect(await screen.findByRole("tab", { name: "Approvals", selected: true })).toBeDefined();
  fireEvent.click(await screen.findByText(/createNoticeDraft/));
  fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
  await waitFor(() => expect(screen.getByTestId("notice-unread-badge").textContent).toBe("2"));
  fireEvent.click(screen.getByTestId("notice-unread-badge"));
  expect(await screen.findByRole("tab", { name: "Notifications", selected: true })).toBeDefined();
  fireEvent.click(screen.getByRole("tab", { name: "Notices" }));
  await screen.findByText("Linked briefing");
  expect(screen.queryByRole("heading", { name: en.agent.automations.pending })).toBeNull();
  expect(screen.queryByText(/createNoticeDraft/)).toBeNull();
  fireEvent.click(screen.getByText("Linked briefing"));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: actionUrl }));
  expect(read).toBe(true);
});
