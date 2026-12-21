// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AutomationForm } from "@/components/agent/automation-form";
import {
  buildCron,
  parseSchedule,
  type Automation,
  type AutomationOptions,
} from "@/components/agent/automation-schedule";
import en from "@/i18n/messages/en-US";
import { AuthzProvider } from "@/lib/authz";
import { AutomationWorkspace } from "@/routes/_dashboard/agent/automations";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Link: ({
    children,
    to,
    search,
  }: {
    children: ReactNode;
    to: string;
    search: Record<string, string>;
  }) => <a href={to + "?" + new URLSearchParams(search).toString()}>{children}</a>,
}));
const options: AutomationOptions = {
  agents: [{ slug: "copilot", name: "Copilot" }],
  userEmail: "alice@example.test",
  defaultTimezone: "Asia/Shanghai",
};
const at = "2026-12-18T01:00:00.000Z";
const rule: Automation = {
  id: 42,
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
function show(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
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
  ["monthly", "0 12 31 * *"],
  ["hourly", "0 */4 * * *"],
  ["custom", "0 0 8 * * 1-5"],
])("round trips %s without changing the schedule", (frequency, cron) => {
  const draft = parseSchedule(cron);
  expect(draft.frequency).toBe(frequency);
  expect(buildCron(draft)).toBe(cron);
});
it("shows the personal email and previews the next run without setup", async () => {
  show(<AutomationForm editing={null} options={options} onClose={vi.fn()} />);
  expect(screen.getByText(options.userEmail)).toBeDefined();
  expect(screen.getByText(en.agent.automations.privateHint)).toBeDefined();
  expect(screen.queryByText(/Service Account|Webhook|Recipients/i)).toBeNull();
  expect(await screen.findByText(/9:00:00 AM/)).toBeDefined();
  expect(Object.fromEntries(new URL(calls[0]!.url).searchParams)).toMatchObject({
    expression: "0 9 * * *",
    timezone: "Asia/Shanghai",
  });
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
  show(<AutomationForm editing={null} options={options} onClose={close} />);
  fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), {
    target: { value: rule.name },
  });
  for (const [name, option] of [[/Agent/, "Copilot"]] as const) {
    fireEvent.keyDown(screen.getByRole("combobox", { name }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: option }));
  }
  fireEvent.change(screen.getByRole("textbox", { name: /Instructions/ }), {
    target: { value: rule.prompt },
  });
  await screen.findByText(/9:00:00 AM/);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(body).toEqual({
    name: rule.name,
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
  show(<AutomationForm editing={rule} options={options} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/^Time\b(?! zone)/), { target: { value: "13:45" } });
  const frequency = screen.getByRole("combobox", { name: /Frequency/ });
  fireEvent.keyDown(frequency, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Custom Cron" }));
  const cron = await screen.findByRole<HTMLInputElement>("textbox", { name: /Cron expression/ });
  expect(cron.value).toBe("45 13 * * *");
  fireEvent.change(cron, { target: { value: "15 6 * * 1-5" } });
  await waitFor(() =>
    expect(new URL(calls.at(-1)!.url).searchParams.get("expression")).toBe("15 6 * * 1-5"),
  );
  expect(await screen.findAllByText(/9:00:00 AM/)).toHaveLength(5);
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
  show(<AutomationForm editing={rule} options={options} onClose={close} />);
  await screen.findByText(/9:00:00 AM/);
  fireEvent.click(screen.getByRole("switch", { name: "Notice" }));
  const save = screen.getByRole("button", { name: "Save" });
  fireEvent.click(save);
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(body).toEqual({ delivery: { notice: { enabled: true } } });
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
                startedAt: at,
                finishedAt: at,
                durationMs: 0,
                triggerType: "scheduled" as const,
                status: "completed" as const,
                skipDelivery: false,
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
  show(<AutomationWorkspace />);
  expect(await screen.findByText("Morning findings")).toBeDefined();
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
  fireEvent.click(screen.getByRole("button", { name: second.name }));
  fireEvent.click(await screen.findByRole("button", { name: "Try a test run" }));
  expect(trigger).toBeUndefined();
  const buttons = await screen.findAllByRole("button", { name: "Test run" });
  fireEvent.click(buttons.at(-1)!);
  await waitFor(() => expect(trigger).toEqual({ skipDelivery: true }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(screen.getByRole("radio", { name: "Paused" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: rule.name })).toBeNull());
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Weekly" } });
  await waitFor(() =>
    expect(calls.some((c) => new URL(c.url).searchParams.get("keyword") === "Weekly")).toBe(true),
  );
  expect(calls.some((c) => c.url.includes("/api/agent/runs"))).toBe(false);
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
  const nameInput = await screen.findByRole<HTMLInputElement>("textbox", { name: /^Name/ });
  expect(nameInput.value).toBe(en.agent.automations.templates.morningName);
  const promptInput = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Instructions/ });
  expect(promptInput.value).toBe(en.agent.automations.templates.morningPrompt);
  expect(screen.getByRole("switch", { name: "Notice" }).getAttribute("aria-checked")).toBe("true");
});
