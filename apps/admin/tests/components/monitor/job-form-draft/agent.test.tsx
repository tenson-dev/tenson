// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { JobFormDialog, type ScheduledJobItem } from "@/components/monitor/job-form-dialog";
import en from "@/i18n/messages/en-US";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";
const { api, server } = await vi.hoisted(() => import("../../../support/api-server"));

beforeEach(() => bindTestRegionalPreferences());
afterEach(cleanup);

it("edits an agent job through named controls and submits only the selected delivery channels", async () => {
  const editing: ScheduledJobItem = {
    id: 7,
    name: "Daily",
    handlerKey: "agent.run",
    handlerName: "Run agent",
    jobGroup: "ops",
    cronExpression: "0 1 * * *",
    status: "paused",
    payload: { agentSlug: "copilot", serviceAccountId: "bot", prompt: "Old report" },
    retryAttempts: 1,
    timeoutMs: 60000,
    builtinKey: null,
    remark: null,
    nextRunAt: null,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-01",
    createdBy: null,
    createdByName: null,
    createdByArchived: false,
  };
  let submitted: unknown;
  server.use(
    api.get("/api/monitor/jobs/cron-preview", ({ response }) =>
      response(200).json({
        valid: true,
        normalized: "0 1 * * *",
        timezone: "UTC",
        nextRuns: [],
        error: null,
      }),
    ),
    api.get("/api/monitor/jobs/agent-options", ({ response }) =>
      response(200).json({
        agents: [{ slug: "copilot", name: "Copilot" }],
        serviceAccounts: [{ id: "bot", name: "Daily Bot", agentSlugs: ["copilot"] }],
        recipients: [{ id: "alice", name: "Alice" }],
      }),
    ),
    api.patch("/api/monitor/jobs/{id}", async ({ request, response }) => {
      submitted = await request.json();
      return response(200).json(editing);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <JobFormDialog
          open
          editing={editing}
          handlers={[
            {
              handlerKey: "agent.run",
              name: "Run agent",
              description: "Run",
              defaultPayload: null,
              payloadHint: "",
            },
          ]}
          onOpenChange={() => {}}
        />
      </IntlProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Daily Bot")).toBeTruthy();
  expect(document.getElementById("job-payload")).toBeNull();
  fireEvent.input(screen.getByDisplayValue("Old report"), { target: { value: "New report" } });
  fireEvent.click(screen.getByRole("switch", { name: "Notice" }));
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText(en.validation.agentJobRecipients)).toBeTruthy();
  expect(submitted).toBeUndefined();
  fireEvent.click(screen.getByRole("checkbox", { name: "Alice" }));
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(submitted).toEqual({
      payload: {
        agentSlug: "copilot",
        serviceAccountId: "bot",
        prompt: "New report",
        delivery: { notice: { enabled: true, recipientUserIds: ["alice"] } },
      },
    }),
  );
});
