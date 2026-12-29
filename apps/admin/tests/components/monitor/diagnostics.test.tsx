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
import { toast } from "@tenson/ui/components/toast";
import { UiLocaleProvider } from "@tenson/ui/lib/locale";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";
import { Route } from "@/routes/_dashboard/monitor/diagnostics";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../support/api-server"));

const historyPath = "/api/monitor/diagnostics/storage-inspections";
const snapshotPath = "/api/monitor/diagnostics/snapshot";
const healthPath = "/api/monitor/diagnostics/health";
const health: ApiComponents["schemas"]["DiagnosticHealth"] = {
  db: { status: "ok", latencyMs: 0 },
  redis: { status: "ok", latencyMs: 12 },
  s3: { status: "error", latencyMs: 105 },
  clamav: { status: "not_configured", latencyMs: null },
};
const report: ApiComponents["schemas"]["StorageInspection"] = {
  id: "ae94f885-9f4c-47e6-9754-b164a6962d01",
  createdAt: "2026-12-02T03:00:00.000Z",
  startedAt: "2026-12-02T03:00:01.000Z",
  updatedAt: "2026-12-02T03:01:00.000Z",
  finishedAt: "2026-12-02T03:01:00.000Z",
  status: "completed",
  triggeredBy: "operator",
  errorMessage: null,
  truncated: true,
  summary: {
    managed: { count: 1200, bytes: 1572864 },
    grace_period: { count: 2, bytes: 256 },
    orphan: { count: 1001, bytes: 4096 },
    retained: { count: 3, bytes: 500 },
    unmanaged: { count: 4, bytes: 512 },
  },
  pendingCleanup: 7,
  quarantined: 0,
};
const sample = [
  {
    key: "files/" + "a".repeat(250) + ".pdf",
    sizeBytes: 2048,
    lastModified: "2026-11-12T10:00:00.000Z",
  },
];
const pending: typeof report = {
  ...report,
  id: "a1a36315-d379-40eb-8679-dc84ac932d8e",
  status: "pending",
  createdAt: "2026-12-03T01:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  summary: null,
  pendingCleanup: null,
  quarantined: null,
  truncated: false,
};
let unbind: () => void;
beforeEach(() => {
  unbind = bindTestRegionalPreferences();
  server.use(
    api.get(healthPath, ({ response }) => response(200).json(health)),
    api.get(historyPath, ({ response }) =>
      response(200).json({ items: [report], total: 1, page: 1, pageSize: 20 }),
    ),
    api.get("/api/monitor/diagnostics/storage-inspections/{id}", ({ response }) =>
      response(200).json({ ...report, orphanSample: sample }),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  unbind();
});

const root = createRootRoute();
const dashboard = createRoute({ getParentRoute: () => root, id: "_dashboard" });
const diagnostics = Route.update({
  path: "/monitor/diagnostics",
  getParentRoute: () => dashboard,
} as Parameters<typeof Route.update>[0]);
const routeTree = root.addChildren([dashboard.addChildren([diagnostics])]);

function show(...permissions: PermissionCode[]) {
  return showAt("/monitor/diagnostics", permissions);
}

async function showAt(url: string, permissions: PermissionCode[]) {
  const authz: AuthzMe = {
    userId: "operator",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    roleCodes: [],
    dataScopes: [],
    isSuperAdmin: false,
    permissions: [PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW, ...permissions],
  };
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [url] }),
    context: {
      authz,
      regional: { locale: "en-US", timezone: "UTC", messages: en },
      publicSettings: publicSettingsDefaults,
    },
    routeTree,
  });
  await router.load();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <UiLocaleProvider locale="en-US">
          <AuthzProvider initialAuthz={authz}>
            <RouterProvider router={router} />
          </AuthzProvider>
        </UiLocaleProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

const labels = en.diagnostics;
const button = (name: string) => screen.getByRole("button", { name });
const getCalls = (path: string) =>
  calls.filter((call) => call.method === "GET" && new URL(call.url).pathname === path);

async function openDetails(id = report.id) {
  fireEvent.click(
    await screen.findByRole("button", {
      name: (name) => name.startsWith(`${labels.view} `) && name.endsWith(`(${id})`),
    }),
  );
  return within(await screen.findByRole("dialog", { name: labels.detailTitle }));
}

function captureDownloads() {
  const urls = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:diagnostics");
  const clicks = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  return { clicks, body: (index: number) => (urls.mock.calls[index]![0] as Blob).text() };
}

it("shows localized probes and a read-only report without inspection or export actions", async () => {
  await show();
  for (const [name, status, latency] of [
    [labels.db, labels.ok, "0 ms"],
    [labels.redis, labels.ok, "12 ms"],
    [labels.s3, labels.error, "105 ms"],
    [labels.clamav, labels.not_configured, "-"],
  ] as const) {
    const card = (await screen.findByText(name)).parentElement!;
    expect(card.textContent).toContain(status);
    expect(card.textContent).toContain("Latency " + latency);
  }
  await screen.findByText(labels.completed);
  expect(screen.queryByRole("button", { name: labels.run })).toBeNull();
  expect(screen.queryByRole("button", { name: /export/i })).toBeNull();
  for (const category of ["managed", "grace_period", "orphan", "retained", "unmanaged"] as const) {
    expect(screen.getAllByText(labels[category]).some((node) => node.tagName === "DT")).toBe(true);
  }
  expect(screen.getByText("1,200").parentElement!.textContent).toContain("1.50 MB");
  screen.getByText("Pending cleanup 7");
  screen.getByText("Quarantined 0");
  screen.getByText(labels.scanLimit);
  const row = within(screen.getByText(labels.completed).closest("tr")!);
  row.getByText(labels.truncated);
  row.getByText("1,001");
  row.getByText("4.00 KB");
  const sheet = await openDetails();
  await sheet.findByText(sample[0]!.key);
  sheet.getByText(labels.scanLimit);
  sheet.getByText("2.00 KB");
  sheet.getByText(/Last modified .*2026/);
  expect(sheet.queryByRole("button", { name: /export|delete/i })).toBeNull();
  expect(getCalls(historyPath + "/" + report.id)).toHaveLength(1);
});

it("refreshes health and history from the header and recovers a failed probe request", async () => {
  server.use(api.get(healthPath, () => new Response(null, { status: 503 }), { once: true }));
  await show();
  await screen.findByText(labels.healthFailed);
  await screen.findByText(labels.completed);
  fireEvent.click(button(en.shell.refresh));
  await screen.findByText(labels.db);
  expect(getCalls(historyPath)).toHaveLength(2);
  expect(getCalls(healthPath)).toHaveLength(2);
  expect(screen.queryByText(labels.healthFailed)).toBeNull();
});

it("queues an inspection, preserves the last completed summary and polls until completion", async () => {
  let next: typeof report | undefined;
  server.use(
    api.post(historyPath, ({ response }) => {
      next = pending;
      return response(202).json(pending);
    }),
    api.get(historyPath, ({ response }) => {
      const items = next ? [next, report] : [report];
      return response(200).json({ items, total: items.length, page: 1, pageSize: 20 });
    }),
  );
  await show(PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT);
  await screen.findByText(labels.completed);
  expect(screen.queryByRole("button", { name: labels.exportSnapshot })).toBeNull();
  fireEvent.click(button(labels.run));
  await screen.findByText(labels.pending);
  screen.getByText("Pending cleanup 7");
  next = { ...report, id: pending.id, pendingCleanup: 9 };
  await screen.findByText("Pending cleanup 9", {}, { timeout: 3500 });
  expect(screen.queryByText(labels.pending)).toBeNull();
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
});

it.each([
  [409, "A storage inspection is already in progress."],
  [503, "Object storage is not configured."],
] as const)("displays the server's inspection error for HTTP %s", async (status, message) => {
  const error = vi.spyOn(toast, "error");
  server.use(
    api.post(historyPath, ({ response }) =>
      status === 409
        ? response(409).json({ code: "CONFLICT", message })
        : response(503).json({ code: "SERVICE_UNAVAILABLE", message }),
    ),
  );
  await show(PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT);
  await screen.findByText(labels.completed);
  fireEvent.click(button(labels.run));
  await waitFor(() => expect(error).toHaveBeenCalledWith(message));
  expect(button(labels.run).hasAttribute("disabled")).toBe(false);
  expect(screen.queryByText(labels.pending)).toBeNull();
});

it("shows a failed inspection's message without offering sample downloads", async () => {
  const failed = {
    ...pending,
    status: "failed",
    errorMessage: "Storage inspection failed while listing objects",
  } as const;
  server.use(
    api.get(historyPath, ({ response }) =>
      response(200).json({ items: [failed], page: 1, pageSize: 20, total: 1 }),
    ),
    api.get("/api/monitor/diagnostics/storage-inspections/{id}", ({ response }) =>
      response(200).json({ ...failed, orphanSample: [] }),
    ),
  );
  await show(PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT);
  await screen.findByText(labels.noCompleted);
  const sheet = await openDetails(failed.id);
  await sheet.findByText(failed.errorMessage);
  expect(sheet.queryByRole("button", { name: /export/i })).toBeNull();
});

it("downloads the selected report's JSON and CSV samples without changing the payload", async () => {
  const { clicks, body } = captureDownloads();
  const csv = "key,sizeBytes,lastModified\r\nfiles/a,2048,2026-11-12";
  server.use(
    api.get("/api/monitor/diagnostics/storage-inspections/{id}/export", ({ request }) =>
      new URL(request.url).searchParams.get("format") === "csv"
        ? new Response(csv, { headers: { "Content-Type": "text/csv" } })
        : Response.json(sample),
    ),
  );
  await show(PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT);
  expect(screen.queryByRole("button", { name: labels.run })).toBeNull();
  const sheet = await openDetails();
  await sheet.findByText(sample[0]!.key);
  for (const [index, format] of ["json", "csv"].entries()) {
    fireEvent.click(
      sheet.getByRole("button", { name: "Export orphan sample (" + format.toUpperCase() + ")" }),
    );
    await waitFor(() => expect(clicks).toHaveBeenCalledTimes(index + 1));
    expect(clicks.mock.contexts[index]).toMatchObject({
      download: "tenson-orphans-" + report.id + "." + format,
    });
  }
  expect(
    getCalls(historyPath + "/" + report.id + "/export").map((call) =>
      new URL(call.url).searchParams.get("format"),
    ),
  ).toEqual(["json", "csv"]);
  expect(JSON.parse(await body(0))).toEqual(sample);
  expect(await body(1)).toBe(csv);
});

it("downloads a redacted snapshot with the attachment filename and prevents duplicate requests", async () => {
  const { clicks, body } = captureDownloads();
  const snapshot = { meta: { schemaVersion: 1 }, health };
  const gate = Promise.withResolvers<void>();
  server.use(
    api.post(snapshotPath, async () => {
      await gate.promise;
      return Response.json(snapshot, {
        headers: { "Content-Disposition": 'attachment; filename="diagnostics.json"' },
      });
    }),
  );
  await show(PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT);
  fireEvent.click(button(labels.exportSnapshot));
  await waitFor(() => expect(button(labels.exportSnapshot).hasAttribute("disabled")).toBe(true));
  gate.resolve();
  await waitFor(() => expect(clicks).toHaveBeenCalledOnce());
  expect(clicks.mock.contexts[0]).toMatchObject({ download: "diagnostics.json" });
  expect(JSON.parse(await body(0))).toEqual(snapshot);
});

it("notifies the operator if exporting a snapshot fails", async () => {
  const error = vi.spyOn(toast, "error");
  const { clicks } = captureDownloads();
  server.use(
    api.post(snapshotPath, ({ response }) =>
      response(503).json({ code: "SERVICE_UNAVAILABLE", message: "Snapshot unavailable" }),
    ),
  );
  await show(PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT);
  fireEvent.click(button(labels.exportSnapshot));
  await waitFor(() => expect(error).toHaveBeenCalledWith("Snapshot unavailable"));
  expect(clicks).not.toHaveBeenCalled();
});

it("finds the last completed report beyond a running first page, independent of the table page", async () => {
  const running = { ...pending, status: "running" } as const;
  const older = {
    ...report,
    id: "ae94f885-9f4c-47e6-9754-b164a6962d00",
    pendingCleanup: 19,
    truncated: false,
  };
  server.use(
    api.get(historyPath, ({ request, response }) => {
      const page = Number(new URL(request.url).searchParams.get("page"));
      const item = [running, report, older][page - 1]!;
      return response(200).json({ items: [item], page, pageSize: 1, total: 3 });
    }),
  );
  await showAt("/monitor/diagnostics?page=3&pageSize=1", []);
  await screen.findByText("Pending cleanup 7");
  expect(screen.queryByText("Pending cleanup 19")).toBeNull();
  const row = within((await screen.findByText(labels.completed)).closest("tr")!);
  row.getByText(labels.full);
  screen.getByText(labels.scanLimit);
});

it("shows one retry alert when summary and table share a failed request", async () => {
  server.use(api.get(historyPath, () => new Response(null, { status: 503 }), { once: true }));
  await show();
  await screen.findByText(labels.historyFailed);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  fireEvent.click(button(en.shell.retry));
  await screen.findByText(labels.completed);
  screen.getByText("Pending cleanup 7");
});

it("uses a timestamped filename when the snapshot has no attachment header", async () => {
  const { clicks } = captureDownloads();
  server.use(api.post(snapshotPath, () => Response.json({ health })));
  await show(PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT);
  fireEvent.click(button(labels.exportSnapshot));
  await waitFor(() => expect(clicks).toHaveBeenCalledOnce());
  expect(clicks.mock.contexts[0]).toMatchObject({
    download: expect.stringMatching(/^tenson-diagnostic-snapshot-\d+\.json$/),
  });
});
