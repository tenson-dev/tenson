// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { publicSettingsDefaults } from "@tenson/shared/settings";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";
import { Route } from "@/routes/_dashboard/monitor/queues";

import { agent, confirmAgentAction } from "../../support/agent-confirmation";
import { catalogs } from "../../support/locales";
import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));
const queue: ApiComponents["schemas"]["QueueOverview"] = {
  name: "mail",
  paused: false,
  allowPause: true,
  allowRetryFailed: true,
  managementMode: "redis_retained",
  counts: { waiting: 3, active: 0, failed: 2, delayed: 0, paused: 0, completed: 5 },
  relatedRoute: null,
};
const job: ApiComponents["schemas"]["QueueJob"] = {
  jobId: "j1",
  jobName: "job-alert",
  status: "failed",
  createdAt: "2026-12-01T00:00:00.000Z",
  processedAt: null,
  finishedAt: null,
  attemptsMade: 1,
  safeSummary: { logId: 81 },
  failedReason: "timeout token=[REDACTED]",
  stacktrace: ["at worker [REDACTED]"],
};
let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
  server.use(
    api.get("/api/monitor/queues", ({ response }) =>
      response(200).json({
        items: [
          queue,
          {
            ...queue,
            name: "file-scans",
            allowRetryFailed: false,
            managementMode: "db_managed",
            relatedRoute: "/system/files",
          },
          {
            ...queue,
            name: "import-jobs",
            allowRetryFailed: false,
            managementMode: "db_managed",
            relatedRoute: "/system/users#imports",
          },
          {
            ...queue,
            name: "export-jobs",
            allowRetryFailed: false,
            managementMode: "db_managed",
            relatedRoute: "/monitor/queues#exports",
          },
        ],
      }),
    ),
    api.get("/api/monitor/queues/{queueName}/jobs", ({ response }) =>
      response(200).json({
        items: [job, { ...job, jobId: "j2" }],
        total: 2,
        page: 1,
        pageSize: 20,
      }),
    ),
  );
});
afterEach(() => {
  cleanup();
  unbind();
});

const root = createRootRoute();
const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
const queues = Route.update({
  path: "/monitor/queues",
  getParentRoute: () => dashboard,
} as Parameters<typeof Route.update>[0]);
const routeTree = root.addChildren([dashboard.addChildren([queues])]);

function show(...permissions: PermissionCode[]) {
  return showQueues("en-US", ...permissions);
}

async function showQueues(locale: keyof typeof catalogs, ...permissions: PermissionCode[]) {
  const authz: AuthzMe = {
    userId: "operator",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    roleCodes: [],
    dataScopes: [],
    isSuperAdmin: false,
    permissions: [PERMISSIONS.MONITOR_QUEUE_LIST, ...permissions],
  };
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/monitor/queues"] }),
    context: {
      authz,
      regional: { locale, timezone: "UTC", messages: catalogs[locale] },
      publicSettings: publicSettingsDefaults,
    },
    routeTree,
  });
  await router.load();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale={locale} messages={catalogs[locale]} timeZone="UTC">
        <UiLocaleProvider locale={locale}>
          <AuthzProvider initialAuthz={authz}>
            <RouterProvider router={router} />
          </AuthzProvider>
        </UiLocaleProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

async function inspect(name: string) {
  const row = (await screen.findByText(name)).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: `Inspect jobs ${name}` }));
  await screen.findAllByText(job.failedReason!);
}

it("lets a read-only viewer inspect safe job details without mutation controls", async () => {
  await show();
  await screen.findByText("mail");
  expect(
    screen
      .getAllByRole("link", { name: /^Related console(?: |$)/ })
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/monitor/queues#exports"]);
  expect(screen.queryByText("Pause")).toBeNull();
  await inspect("mail");
  expect(screen.getAllByText("81")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Redacted stack trace job-alert (j1)" }));
  await screen.findByText("at worker [REDACTED]");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
});

it("links to the file and import consoles with the required domain permissions", async () => {
  await show(
    PERMISSIONS.SYSTEM_FILE_LIST,
    PERMISSIONS.SYSTEM_USER_LIST,
    PERMISSIONS.SYSTEM_USER_IMPORT,
  );
  await screen.findByText("file-scans");
  for (const queueName of ["file-scans", "import-jobs", "export-jobs"]) {
    expect(screen.getByRole("link", { name: `Related console · ${queueName}` })).toBeTruthy();
  }
  expect(
    screen
      .getAllByRole("link", { name: /^Related console(?: |$)/ })
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/system/files", "/system/users#imports", "/monitor/queues#exports"]);
});

it("disables retry and selection on database-managed queues even for operators", async () => {
  await show(PERMISSIONS.MONITOR_QUEUE_OPERATE);
  await inspect("file-scans");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
});

it("confirms a single job and clears that job from the current selection after retry", async () => {
  server.use(
    api.post("/api/monitor/queues/{queueName}/jobs/{jobId}/retry", ({ response }) =>
      response(200).json({ retried: 1, skipped: 0, failed: 0, truncated: false }),
    ),
  );
  await show(PERMISSIONS.MONITOR_QUEUE_OPERATE);
  await inspect("mail");
  fireEvent.click(screen.getByRole("checkbox", { name: "Select job j1" }));
  await screen.findByRole("button", { name: "Retry selected jobs" });
  expect(screen.queryByRole("button", { name: "Retry matching jobs" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry job-alert (j1)" }));
  expect(calls.some((request) => request.method === "POST")).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm retry" }));
  await screen.findByText("Requeued 1, skipped 0, failed to requeue 0.");
  expect(screen.queryByText("Retry selected jobs")).toBeNull();
  expect(new URL(calls.find((request) => request.method === "POST")!.url).pathname).toBe(
    "/api/monitor/queues/mail/jobs/j1/retry",
  );
});

it("confirms an explicit selection, posts only the selected IDs and reports partial results", async () => {
  server.use(
    api.post("/api/monitor/queues/{queueName}/jobs/retry-batch", ({ response }) =>
      response(200).json({ retried: 1, skipped: 1, failed: 0, truncated: false }),
    ),
  );
  await show(PERMISSIONS.MONITOR_QUEUE_OPERATE);
  await inspect("mail");
  expect(agent.snapshot().map((entry) => entry.label)).toContain("Select job j1");
  for (const id of ["j1", "j2"]) {
    const input = screen.getByRole("checkbox", { name: "Select job " + id });
    expect(input.id).toBeTruthy();
    fireEvent.click(input);
  }
  fireEvent.click(await screen.findByRole("button", { name: "Retry selected jobs" }));
  expect(calls.some((request) => request.method === "POST")).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Confirm retry" }));
  await screen.findByText("Requeued 1, skipped 1, failed to requeue 0.");
  expect(screen.queryByText("Retry selected jobs")).toBeNull();
  const request = calls.find((call) => call.method === "POST")!;
  expect(new URL(request.url).pathname).toBe("/api/monitor/queues/mail/jobs/retry-batch");
  expect(await request.clone().json()).toEqual({ jobIds: ["j1", "j2"] });
});

it("reuses list filters in the confirmed retry and hides actions outside the failed status", async () => {
  server.use(
    api.post("/api/monitor/queues/{queueName}/jobs/retry-batch", ({ response }) =>
      response(200).json({ retried: 200, skipped: 0, failed: 0, truncated: true }),
    ),
  );
  await show(PERMISSIONS.MONITOR_QUEUE_OPERATE);
  await inspect("mail");
  expect(screen.queryByRole("button", { name: "Retry matching jobs" })).toBeNull();
  const statusTrigger = () =>
    screen
      .getAllByRole("button", { name: /Job status/i })
      .find((button) => button.getAttribute("aria-haspopup") === "menu")!;
  fireEvent.click(statusTrigger());
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Failed" }));
  await waitFor(() => expect(new URL(calls.at(-1)!.url).searchParams.get("status")).toBe("failed"));
  fireEvent.input(screen.getByLabelText("Search job names"), { target: { value: "alert" } });
  fireEvent.input(screen.getByLabelText("Search failure reasons"), {
    target: { value: "timeout" },
  });
  await waitFor(() => {
    const params = new URL(calls.at(-1)!.url).searchParams;
    expect(params.get("jobName")).toBe("alert");
    expect(params.get("errorKeyword")).toBe("timeout");
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry matching jobs" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm retry" }));
  await screen.findByText(/200-job limit/);
  const request = calls.find((call) => call.method === "POST")!;
  expect(await request.clone().json()).toEqual({
    filters: { jobName: "alert", errorKeyword: "timeout" },
  });
  fireEvent.click(statusTrigger());
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Active" }));
  await waitFor(() => expect(new URL(calls.at(-1)!.url).searchParams.get("status")).toBe("active"));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  expect(screen.queryByLabelText("Search failure reasons")).toBeNull();
  expect(screen.queryByText(/200-job limit/)).toBeNull();
});

describe.each([
  ["zh-CN", "mail 的操作", "确认暂停", "确认恢复"],
  ["en-US", "Actions for mail", "Confirm pause", "Confirm resume"],
  ["ja-JP", "mail の操作", "一時停止を確定", "再開を確定"],
] as const)("queue actions in %s", (locale, menu, confirmPause, confirmResume) => {
  it.each(["pause", "resume"] as const)(
    "requires confirmation to %s processing",
    async (action) => {
      const paused = action === "resume";
      const t = catalogs[locale].queues;
      server.use(
        api.get("/api/monitor/queues", ({ response }) =>
          response(200).json({ items: [{ ...queue, paused }] }),
        ),
        api.post("/api/monitor/queues/{queueName}/pause", ({ response }) =>
          response(200).json({ paused: true }),
        ),
        api.post("/api/monitor/queues/{queueName}/resume", ({ response }) =>
          response(200).json({ paused: false }),
        ),
      );
      await showQueues(locale, PERMISSIONS.MONITOR_QUEUE_OPERATE);
      const row = (await screen.findByText("mail")).closest("tr")!;
      fireEvent.click(within(row).getByRole("button", { name: menu }));
      fireEvent.click(await screen.findByText(t[action]));
      await screen.findByRole("alertdialog");
      const posts = () =>
        calls.filter((r) => r.method === "POST").map((r) => new URL(r.url).pathname);
      await confirmAgentAction(
        paused ? confirmResume : confirmPause,
        paused ? t.resumeHint : t.pauseHint,
        () => expect(posts()).toEqual([]),
      );
      await waitFor(() => expect(posts()).toEqual([`/api/monitor/queues/mail/${action}`]));
    },
  );
});
