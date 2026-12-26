// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAgent } from "@ui-sdk/react/agent";
import type { ReactElement } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { DepartmentUsage } from "@/components/metering/department-usage";
import { QuotaDialog } from "@/components/metering/quota-dialog";
import messages from "@/i18n/messages/en-US";
import { AuthzProvider } from "@/lib/auth/authz";
import { AdminColorSchemeContext, createAdminColorScheme } from "@/lib/layout/color-scheme";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../../support/api-server"));
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client = new QueryClient();
  return bindTestRegionalPreferences();
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show(element: ReactElement) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  render(
    <QueryClientProvider client={client}>
      <RouterContextProvider router={router}>
        <IntlProvider locale="en-US" messages={messages} timeZone="UTC">
          <AuthzProvider
            initialAuthz={{
              userId: "user",
              isSuperAdmin: true,
              deptId: 1,
              deptPath: "1",
              deptName: "Sales",
              dataScopes: [],
              roleCodes: [],
              permissions: [],
            }}
          >
            {element}
          </AuthzProvider>
        </IntlProvider>
      </RouterContextProvider>
    </QueryClientProvider>,
  );
}

it("requires a limit and submits an AI request quota by default without non-AI metrics", async () => {
  let body: unknown;
  server.use(
    api.post("/api/metering/quotas", async ({ request, response }) => {
      const input = await request.json();
      body = input;
      return response(201).json({ ...input, id: 1 });
    }),
  );
  const close = vi.fn();
  const user = userEvent.setup();
  show(<QuotaDialog editing={null} onClose={close} />);
  const save = await screen.findByRole("button", { name: "Save" });
  expect(
    createAgent()
      .snapshot()
      .some((item) => item.label === "Save"),
  ).toBe(true);

  // Only AI metrics appear — retired non-AI metrics are absent.
  expect(screen.getByRole("radio", { name: "AI requests" })).toBeDefined();
  expect(screen.getByRole("radio", { name: "AI tokens" })).toBeDefined();
  expect(screen.getByRole("radio", { name: "Evaluation tokens" })).toBeDefined();
  expect(screen.queryByText(/API Key requests/i)).toBeNull();
  expect(screen.queryByText(/Rows exported/i)).toBeNull();
  expect(screen.queryByText(/Storage \(bytes\)/i)).toBeNull();

  await user.click(save);
  expect(await screen.findByText("Fill in this field.")).toBeDefined();
  expect(calls).toHaveLength(0);
  await user.type(screen.getByRole("textbox", { name: "Limit" }), "15");
  await user.click(save);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(body).toEqual({
    scopeType: "global",
    scopeId: "*",
    metricCode: "ai.requests",
    period: "minute",
    limit: 15,
  });
});

it("supports monthly budget quotas across all AI metrics", async () => {
  const user = userEvent.setup();
  show(<QuotaDialog editing={null} onClose={vi.fn()} />);
  await user.click(await screen.findByRole("radio", { name: "AI tokens" }));
  await user.click(screen.getByRole("combobox", { name: "Period" }));
  await user.click(await screen.findByRole("option", { name: "Monthly budget (micro-USD)" }));
  expect(screen.getByRole("textbox", { name: "Budget (micro-USD)" })).toBeDefined();
});

it("changes a Department AI quota without allowing its target to be reassigned", async () => {
  const editing = {
    id: 12,
    scopeType: "dept",
    scopeId: "1",
    targetName: "Sales",
    metricCode: "ai.requests",
    period: "month",
    limit: 10,
  } as const;
  let body: unknown;
  server.use(
    api.patch("/api/metering/quotas/{id}", async ({ request, response }) => {
      body = await request.json();
      return response(200).json({ ...editing, limit: 25 });
    }),
  );
  const close = vi.fn();
  const user = userEvent.setup();
  show(<QuotaDialog editing={editing} onClose={close} />);
  expect(await screen.findByText(/Sales · AI requests · Monthly units/)).toBeDefined();
  expect(screen.queryByRole("combobox")).toBeNull();
  const input = screen.getByRole("textbox", { name: "Limit" });
  await user.clear(input);
  await user.type(input, "25");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(new URL(calls[0]!.url).pathname).toBe("/api/metering/quotas/12");
  expect(body).toEqual({ limit: 25 });
});

it("switches 30-day Department trends via the 4-card KPI strip exclusively across AI metrics", async () => {
  const user = userEvent.setup();
  server.use(
    api.get("/api/metering/usage", ({ request, response }) => {
      const metric = new URL(request.url).searchParams.get("metricCode");
      const quantity = metric === "ai.tokens" ? "12500" : metric === "eval.judge" ? "300" : "42";
      return response(200).json({
        throughDay: "2026-03-01",
        estimatedCostMicroUsd: "1234567",
        quantity,
        costMicroUsd: "0",
        items: [
          {
            deptId: 1,
            deptName: "Sales",
            estimatedCostMicroUsd: "1234567",
            dailyEstimatedCostMicroUsd: { "2026-02-28": "1234567" },
            quantity,
            costMicroUsd: "0",
            daily: { "2026-02-28": quantity },
          },
        ],
      });
    }),
  );
  const setOption = vi.fn();
  show(
    <AdminColorSchemeContext value={createAdminColorScheme("system")}>
      <DepartmentUsage initChart={() => ({ setOption, resize: vi.fn(), dispose: vi.fn() })} />
    </AdminColorSchemeContext>,
  );

  expect(await screen.findByRole("img", { name: "Sales: 42 requests" })).toBeDefined();
  expect(await screen.findByText("$1.234567")).toBeDefined();
  expect(await screen.findByText("42")).toBeDefined();
  expect(await screen.findByText("12,500")).toBeDefined();
  expect(await screen.findByText("300")).toBeDefined();
  expect(screen.queryByRole("combobox", { name: "Metric" })).toBeNull();
  expect(screen.queryByText(/Total:/)).toBeNull();
  expect(screen.queryByRole("radio", { name: /API Key requests/i })).toBeNull();

  const requestsCard = screen.getByRole("radio", { name: /AI requests/i });
  const tokensCard = screen.getByRole("radio", { name: /AI tokens/i });
  const judgeCard = screen.getByRole("radio", { name: /Evaluation tokens/i });
  const costCard = screen.getByRole("radio", { name: /Estimated cost/i });
  expect(requestsCard.getAttribute("aria-checked")).toBe("true");

  await user.click(tokensCard);
  expect(tokensCard.getAttribute("aria-checked")).toBe("true");
  expect(await screen.findByRole("img", { name: "Sales: 12,500 tokens" })).toBeDefined();

  await user.keyboard("{ArrowRight}");
  expect(judgeCard.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(judgeCard);
  expect(await screen.findByRole("img", { name: "Sales: 300 tokens" })).toBeDefined();
  expect(setOption.mock.calls.at(-1)?.[0].series[0].data.slice(-3)).toEqual([0, 300, 0]);

  await user.click(costCard);
  expect(costCard.getAttribute("aria-checked")).toBe("true");
  expect(await screen.findByRole("img", { name: "Sales: $1.234567" })).toBeDefined();
  const chart = setOption.mock.calls.at(-1)?.[0];
  expect(chart.series[0].data).toHaveLength(30);
  expect(chart.series[0].data.slice(-3)).toEqual([0, 1234567, 0]);
  expect(chart.tooltip.valueFormatter(1)).toBe("$0.000001");
});
